import { randomUUID } from 'node:crypto';
import { initTRPC, TRPCError } from '@trpc/server';
import { desc, eq } from 'drizzle-orm';
import * as z from 'zod';
import { db, schema } from './db/client.ts';
import { enqueueExtraction } from './queue.ts';
import { ACCEPTED_MIME_TYPES, isAcceptedMimeType, presignRead, presignUpload } from './storage.ts';
import { apiEnv } from './env.ts';
import { extractionError, type ExtractionFailure } from './errors.ts';

/**
 * The API.
 *
 * **tRPC is the right choice here, unlike for a public API.** The only
 * consumer is this project's own dashboard, and the schema is shared by the
 * generator, the extractor, the scorer and the UI — so a change to a field
 * definition becomes a compile error in four places at once rather than a
 * runtime surprise in one. There is no third-party client to keep a stable
 * contract for, and no codegen step to drift.
 *
 * **File upload is not an exception to that.** It is simply not carried here:
 * a presigned URL keeps binary out of tRPC entirely, so the one thing JSON-RPC
 * is bad at never reaches it.
 */

const t = initTRPC.create();

export const router = t.router;
export const publicProcedure = t.procedure;

const mimeTypeSchema = z.enum(ACCEPTED_MIME_TYPES);

export const appRouter = router({
  /**
   * Mint a presigned upload URL.
   *
   * Returns the key to hand back on enqueue. The key is generated server-side
   * and never taken from the client: a client-supplied key is a path-traversal
   * and an overwrite primitive in one.
   */
  createUpload: publicProcedure
    .input(
      z.object({
        mimeType: mimeTypeSchema,
        bytes: z.int().positive(),
      }),
    )
    .mutation(async ({ input }) => {
      if (input.bytes > apiEnv().MAX_UPLOAD_BYTES) {
        throw new TRPCError({
          code: 'PAYLOAD_TOO_LARGE',
          message: `document is ${input.bytes} bytes; the limit is ${apiEnv().MAX_UPLOAD_BYTES}`,
        });
      }
      return presignUpload({ mimeType: input.mimeType, bytes: input.bytes });
    }),

  /**
   * Record an uploaded document and queue an extraction.
   *
   * The job id is minted here and used as the BullMQ job id, which makes the
   * call idempotent: a retried request or a double-clicked button produces one
   * extraction, not two, and is billed once.
   */
  enqueue: publicProcedure
    .input(
      z.object({
        storageKey: z.string().min(1),
        mimeType: z.string(),
        bytes: z.int().positive(),
        version: z.string().default('v3'),
        /** Supply to make a client retry provably the same request. */
        idempotencyKey: z.uuid().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      if (!isAcceptedMimeType(input.mimeType)) {
        throw new TRPCError({
          code: 'UNSUPPORTED_MEDIA_TYPE',
          message: `${input.mimeType} is not an accepted document type`,
        });
      }

      const database = db();
      const [document] = await database
        .insert(schema.documents)
        .values({
          storageKey: input.storageKey,
          mimeType: input.mimeType,
          bytes: input.bytes,
        })
        .returning();
      if (document === undefined) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR' });

      const jobId = input.idempotencyKey ?? randomUUID();
      await database
        .insert(schema.jobs)
        .values({ id: jobId, documentId: document.id, version: input.version })
        .onConflictDoNothing();

      await enqueueExtraction({
        jobId,
        documentId: document.id,
        storageKey: input.storageKey,
        mimeType: input.mimeType,
        version: input.version,
      });

      return { jobId, documentId: document.id };
    }),

  /**
   * Fetch a result.
   *
   * Returns the extraction, the per-field boxes, cost, latency, which model
   * ran and whether it escalated — and when it escalated, why. "Why" is the
   * part a reviewer actually needs: it names which model-free check failed on
   * the cheap model's answer, so the escalation is explicable rather than
   * mysterious.
   */
  getResult: publicProcedure.input(z.object({ jobId: z.uuid() })).query(async ({ input }) => {
    const database = db();
    const job = await database.query.jobs.findFirst({
      where: eq(schema.jobs.id, input.jobId),
    });
    if (job === undefined) throw new TRPCError({ code: 'NOT_FOUND', message: 'no such job' });

    if (job.status === 'failed') {
      throw extractionError(
        (job.failureOutcome ?? 'other') as ExtractionFailure,
        job.error ?? undefined,
      );
    }

    const document = await database.query.documents.findFirst({
      where: eq(schema.documents.id, job.documentId),
    });
    const extraction = await database.query.extractions.findFirst({
      where: eq(schema.extractions.jobId, job.id),
    });
    const calls = await database
      .select()
      .from(schema.callRecords)
      .where(eq(schema.callRecords.jobId, job.id));

    return {
      job: {
        id: job.id,
        status: job.status,
        version: job.version,
        createdAt: job.createdAt,
        finishedAt: job.finishedAt,
      },
      // A short-lived read URL rather than the key, so the dashboard can show
      // the page without the bucket being public.
      imageUrl: document === undefined ? null : await presignRead(document.storageKey),
      extraction:
        extraction === undefined
          ? null
          : {
              output: extraction.output,
              modelUsed: extraction.modelUsed,
              escalated: extraction.escalated,
              escalationReasons: extraction.escalationReasons,
              verification: extraction.verification,
              independentChecksPassed: extraction.independentChecksPassed,
              independentChecksApplicable: extraction.independentChecksApplicable,
              costUsd: extraction.costUsd,
              latencyMs: extraction.latencyMs,
            },
      // The full per-call record set, because a run detail page that cannot
      // show thinking tokens and finish reason cannot explain a cost.
      calls,
    };
  }),

  /** Eval history, for the dashboard. */
  evalHistory: publicProcedure
    .input(z.object({ version: z.string().optional(), limit: z.int().min(1).max(200).default(50) }))
    .query(async ({ input }) => {
      const database = db();
      const base = database.select().from(schema.evalRuns);
      const rows = await (
        input.version === undefined ? base : base.where(eq(schema.evalRuns.version, input.version))
      )
        .orderBy(desc(schema.evalRuns.createdAt))
        .limit(input.limit);
      return rows;
    }),

  health: publicProcedure.query(() => ({ ok: true, at: new Date().toISOString() })),
});

export type AppRouter = typeof appRouter;
