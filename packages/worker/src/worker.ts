import { createHash } from 'node:crypto';
import process from 'node:process';
import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { eq } from 'drizzle-orm';
import { runChecks, STRONG_MODEL, verdict } from '@qiyas/schema';
import {
  annotateSpan,
  apiEnv,
  db,
  deadLetterQueue,
  EXTRACTION_QUEUE,
  readObject,
  schema,
  withModelSpan,
  type ExtractionJobData,
} from '@qiyas/api';
import { ProviderClient, extractDocument, toVerifiable, versionById } from '@qiyas/harness';

/**
 * The extraction worker.
 *
 * It is a separate process from the API on purpose. A model call takes seconds
 * and the service answers in milliseconds; running them in one process means
 * the slow thing decides how responsive the fast thing is, and a burst of
 * uploads becomes a burst of timeouts on `getResult`.
 */

const CONCURRENCY = Number(process.env['WORKER_CONCURRENCY'] ?? '4');

function connection(): Redis {
  return new Redis(apiEnv().REDIS_URL, { maxRetriesPerRequest: null });
}

async function handle(job: Job<ExtractionJobData>): Promise<void> {
  const database = db();
  const { jobId, documentId, storageKey, mimeType, version: versionId } = job.data;
  const version = versionById(versionId);
  const started = Date.now();

  await database
    .update(schema.jobs)
    .set({ status: 'running', startedAt: new Date(), attempts: job.attemptsMade + 1 })
    .where(eq(schema.jobs.id, jobId));

  const image = await readObject(storageKey);

  // The content hash lands on first read rather than at upload: the API never
  // sees the bytes, which is the whole point of the presigned URL.
  await database
    .update(schema.documents)
    .set({ sha256: createHash('sha256').update(image).digest('hex') })
    .where(eq(schema.documents.id, documentId));

  const client = new ProviderClient();
  const attempt = await withModelSpan(
    {
      modelId: version.models[0] ?? 'unknown',
      version: versionId,
      documentId,
      attempt: job.attemptsMade + 1,
    },
    async (span) => {
      const result = await extractDocument({
        documentId,
        repeat: 1,
        image: { data: image, mimeType },
        version,
        client,
      });
      const last = result.calls.at(-1);
      if (last !== undefined) annotateSpan(span, last);
      return result;
    },
  );

  // Every call is persisted, including the ones that failed and the escalation
  // that followed. They were billed, so the cost column has to see them.
  for (const call of attempt.calls) {
    await database.insert(schema.callRecords).values({
      jobId,
      attempt: call.attempt,
      modelId: call.modelId,
      thinkingLevel: call.thinkingLevel,
      mediaResolution: call.mediaResolution,
      seed: call.seed,
      promptHash: call.promptHash,
      schemaHash: call.schemaHash,
      inputTokens: call.tokens.promptTokenCount,
      cachedTokens: call.tokens.cachedContentTokenCount,
      outputTokens: call.tokens.candidatesTokenCount,
      thinkingTokens: call.tokens.thoughtsTokenCount,
      finishReason: call.finishReason ?? null,
      outcome: call.outcome,
      canary: call.canary,
      costUsd: call.costUsd,
      modelLatencyMs: Math.round(call.modelLatencyMs),
      wallClockMs: Math.round(call.wallClockMs),
      afterRateLimit: call.afterRateLimit,
    });
  }

  if (attempt.output === null) {
    // The typed outcome of the last call is the failure class. Recording it
    // rather than a generic message is what lets the API answer with something
    // the caller can act on instead of a bare 500.
    const outcome = attempt.calls.at(-1)?.outcome ?? 'other';
    await database
      .update(schema.jobs)
      .set({
        status: 'failed',
        failureOutcome: outcome,
        error: attempt.calls.at(-1)?.error ?? 'the extraction produced no output',
        finishedAt: new Date(),
      })
      .where(eq(schema.jobs.id, jobId));
    throw new Error(`extraction failed: ${outcome}`);
  }

  const checks = verdict(runChecks(toVerifiable(attempt.output, version.normaliser)));
  const costUsd = attempt.calls.reduce((sum, c) => sum + c.costUsd, 0);

  await database.insert(schema.extractions).values({
    jobId,
    output: attempt.output,
    modelUsed: attempt.calls.at(-1)?.modelId ?? STRONG_MODEL,
    escalated: attempt.escalated,
    escalationReasons: attempt.escalationReasons,
    verification: checks.results,
    independentChecksPassed: checks.independentPassed,
    independentChecksApplicable: checks.independentApplicable,
    costUsd,
    latencyMs: Date.now() - started,
  });

  await database
    .update(schema.jobs)
    .set({ status: 'succeeded', finishedAt: new Date() })
    .where(eq(schema.jobs.id, jobId));
}

export function startWorker(): Worker<ExtractionJobData> {
  const worker = new Worker<ExtractionJobData>(EXTRACTION_QUEUE, handle, {
    connection: connection(),
    // Bounded, and lower than it could be. Each in-flight job is a model call
    // against a shared rate limit; more concurrency past that point converts
    // throughput into 429s and backoff.
    concurrency: CONCURRENCY,
  });

  worker.on('failed', (job, error) => {
    // A job that has exhausted its attempts goes to the dead-letter queue
    // rather than vanishing. A queue that discards its failures cannot be
    // debugged, and the one thing somebody will want to look at is the job
    // that never succeeded.
    if (job === undefined || job.attemptsMade < (job.opts.attempts ?? 1)) return;
    // Reuse the job's own id so a redelivery cannot queue the same corpse
    // twice. Without an id BullMQ would mint one per delivery.
    const jobId = job.id;
    void deadLetterQueue().add(
      'dead',
      { ...job.data, reason: error.message },
      jobId === undefined ? {} : { jobId },
    );
  });

  return worker;
}

if (import.meta.main) {
  const worker = startWorker();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      // Wait for in-flight jobs: killing mid-call leaves a job marked running
      // that nothing will finish, and the model call is billed either way.
      void worker.close().then(() => process.exit(0));
    });
  }
}
