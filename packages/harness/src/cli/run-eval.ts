import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { canonicalJson, PROVIDER_PROFILE } from '@qiyas/schema';
import { loadRecord } from '../generator/corpus.ts';
import { hashValue, shortHash } from '../hash.ts';
import { EVIDENCE_DIR } from '../paths.ts';
import { latencySummary, type EvalResult } from '../scoring/eval-result.ts';
import { judgeOrientation } from '../scoring/localisation.ts';
import {
  aggregate,
  perFieldAccuracy,
  scoreDocument,
  type DocumentScore,
} from '../scoring/score.ts';
import { allSlices } from '../scoring/slices.ts';
import { toDocumentRow } from '../scoring/document-row.ts';
import { clusterBootstrapCI, naiveBinomialCI } from '../scoring/stats.ts';
import { runEval, type RunOutcome } from '../run/runner.ts';
import { versionById } from '../versions/index.ts';

/**
 * Run one version over the corpus and write its evidence file.
 *
 * This is the command behind every model-call row of the README table. It is
 * deliberately separate from `pnpm test`: the unit suite never touches the
 * network, and this one spends money.
 */

function parseFlag(argv: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

export async function scoreRun(outcome: RunOutcome, versionId: string): Promise<EvalResult> {
  const version = versionById(versionId);

  // One score per repeat, so the bootstrap sees the repeats of a document as
  // one cluster rather than as separate observations.
  const perDocument: Array<{ documentId: string; scores: DocumentScore[] }> = [];
  for (const result of outcome.results) {
    const record = await loadRecord(result.entry.id);
    const scores = result.attempts.map((attempt) =>
      scoreDocument({
        documentId: result.entry.id,
        truth: record.truth,
        expectedBoxes: record.boxes,
        // A failed extraction scores as a document of nulls rather than being
        // dropped. Dropping it would quietly raise the accuracy of a version
        // that fails often, which is the opposite of what the column should do.
        prediction: attempt.output ?? emptyPrediction(),
        normaliser: version.normaliser,
      }),
    );
    perDocument.push({ documentId: result.entry.id, scores });
  }

  // The headline aggregate uses one representative score per document: the
  // mean over its repeats. Pooling every repeat as a separate row would
  // weight documents by how many times they happened to run.
  const representative = perDocument.map(({ scores }) => {
    const first = scores[0];
    if (first === undefined) throw new Error('a document produced no scores');
    if (scores.length === 1) return first;
    return {
      ...first,
      weighted: scores.reduce((s, x) => s + x.weighted, 0) / scores.length,
      unweighted: scores.reduce((s, x) => s + x.unweighted, 0) / scores.length,
    };
  });

  const metrics = aggregate(representative);
  const interval = clusterBootstrapCI(
    perDocument.map(({ documentId, scores }) => ({
      documentId,
      repeats: scores.map((s) => s.weighted),
    })),
  );

  let microCorrect = 0;
  let microTotal = 0;
  for (const score of representative) {
    for (const o of score.outcomes) {
      microTotal += 1;
      microCorrect += o.score;
    }
  }

  // Cost attributed per document, so the gate can compare cost paired. A
  // routed document pays for both calls, which is exactly the thing the
  // escalation-rate breakeven is about.
  const costByDocument = new Map<string, number>();
  for (const call of outcome.calls) {
    costByDocument.set(call.documentId, (costByDocument.get(call.documentId) ?? 0) + call.costUsd);
  }

  const byOutcome: Record<string, number> = {};
  for (const call of outcome.calls) byOutcome[call.outcome] = (byOutcome[call.outcome] ?? 0) + 1;

  // Only unretried calls go into the published latency series. A call that
  // followed a 429 carries our backoff, which is our queueing and not the
  // model's latency.
  const cleanLatencies = outcome.calls
    .filter((c) => !c.afterRateLimit && c.outcome !== 'timeout')
    .map((c) => c.modelLatencyMs);

  const tokens = outcome.calls.reduce(
    (acc, c) => ({
      input: acc.input + c.tokens.promptTokenCount - c.tokens.cachedContentTokenCount,
      cached: acc.cached + c.tokens.cachedContentTokenCount,
      output: acc.output + c.tokens.candidatesTokenCount,
      thinking: acc.thinking + c.tokens.thoughtsTokenCount,
    }),
    { input: 0, cached: 0, output: 0, thinking: 0 },
  );

  const documents = representative.length;

  return {
    provenance: { ...outcome.provenance, profileHash: hashValue(PROVIDER_PROFILE), n: documents },
    metrics,
    interval,
    naiveInterval: naiveBinomialCI(microCorrect, microTotal),
    perDocument: representative.map((score) =>
      toDocumentRow(score, costByDocument.get(score.documentId) ?? 0),
    ),
    perField: perFieldAccuracy(representative),
    slices: allSlices(representative, outcome.manifest.documents),
    orientation: judgeOrientation(representative.map((s) => s.localisation)),
    cost: {
      totalUsd: outcome.spentUsd,
      perDocumentUsd: documents === 0 ? 0 : outcome.spentUsd / documents,
      inputTokens: tokens.input,
      cachedTokens: tokens.cached,
      outputTokens: tokens.output,
      thinkingTokens: tokens.thinking,
    },
    latency: {
      modelMs: latencySummary(cleanLatencies),
      documentsPerMinute:
        outcome.wallClockMs === 0 ? null : (documents / outcome.wallClockMs) * 60_000,
      rateLimitedRequests: outcome.calls.filter((c) => c.afterRateLimit).length,
      timedOutRequests: outcome.calls.filter((c) => c.outcome === 'timeout').length,
      timeoutMs: 0,
    },
    outcomes: {
      byOutcome,
      // A call that sent a schema but did not get a canary back was not
      // constrained, whatever its status code said.
      canaryFailures:
        version.schema === null
          ? 0
          : outcome.calls.filter((c) => c.outcome === 'ok' && c.canary === null).length,
    },
    ...(outcome.abortedBySpendGuard ? { abortedBySpendGuard: true } : {}),
  };
}

function emptyPrediction() {
  const boxes = Object.fromEntries(
    [
      'reference',
      'valueDate',
      'currency',
      'senderName',
      'senderAccount',
      'beneficiaryName',
      'beneficiaryAccount',
      'beneficiaryIban',
      'narration',
      'amount',
      'totalFees',
      'totalDebited',
    ].map((f) => [f, null]),
  );
  return {
    reference: null,
    valueDate: null,
    currency: null,
    senderName: null,
    senderAccount: null,
    beneficiaryName: null,
    beneficiaryAccount: null,
    beneficiaryIban: null,
    narration: null,
    amount: null,
    fees: [],
    totalFees: null,
    totalDebited: null,
    boxes,
  } as unknown as Parameters<typeof scoreDocument>[0]['prediction'];
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const versionId = parseFlag(argv, 'version') ?? 'v0';
  const version = versionById(versionId);
  const repeats = Number(parseFlag(argv, 'repeats') ?? '1');
  const limitFlag = parseFlag(argv, 'limit');
  const limit = limitFlag === undefined ? undefined : Number(limitFlag);
  if (limit !== undefined) {
    console.error(
      `WARNING: running only ${limit} documents. A published row is the full corpus; the provenance header records n so this cannot be mistaken for one.`,
    );
  }

  const outcome = await runEval({
    version,
    repeats,
    ...(limit === undefined ? {} : { limit }),
    onProgress: (done, total) => {
      if (done % 10 === 0 || done === total) process.stdout.write(`\r  ${done}/${total}   `);
    },
  });
  process.stdout.write('\n');

  const result = await scoreRun(outcome, versionId);
  await mkdir(EVIDENCE_DIR, { recursive: true });
  const file = path.join(EVIDENCE_DIR, `${versionId}.json`);
  await writeFile(file, `${canonicalJson(result)}\n`, 'utf8');

  console.log(`${version.label}`);
  console.log(
    `  corpus          ${shortHash(result.provenance.corpusHash)}  n=${result.metrics.n}  repeats=${repeats}  concurrency=${result.provenance.concurrency}`,
  );
  console.log(
    `  field accuracy  ${pct(result.metrics.fieldAccuracy)} +/- ${result.interval.halfWidthPoints.toFixed(1)} points`,
  );
  console.log(
    `                  naive interval would be +/- ${result.naiveInterval.halfWidthPoints.toFixed(1)}`,
  );
  console.log(`  hallucination   ${pct(result.metrics.hallucinationRate)}`);
  console.log(`  omission        ${pct(result.metrics.omissionRate)}`);
  console.log(`  plausible subs  ${pct(result.metrics.plausibleSubstitutionRate)}`);
  console.log(`  localisation    ${pct(result.metrics.localisationAccuracy)}`);
  console.log(
    `  model latency   p50 ${result.latency.modelMs.p50.toFixed(0)}ms  p95 ${result.latency.modelMs.p95.toFixed(0)}ms`,
  );
  console.log(
    `  cost            $${result.cost.totalUsd.toFixed(4)} total, $${result.cost.perDocumentUsd.toFixed(5)}/document`,
  );
  console.log(
    `  outcomes        ${Object.entries(result.outcomes.byOutcome)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ')}`,
  );
  if (result.outcomes.canaryFailures > 0) {
    console.error(
      `  WARNING: ${result.outcomes.canaryFailures} call(s) returned no canary. Constrained decoding was not applied, so these accuracy figures are not from a constrained generation.`,
    );
  }
  if (result.orientation.conventionLikelyWrong) {
    console.error(
      `  WARNING: boxes read better transposed (${result.orientation.meanTransposedIou.toFixed(3)} vs ${result.orientation.meanIou.toFixed(3)}). The axis-order assumption is probably wrong.`,
    );
  }
  if (result.abortedBySpendGuard === true) {
    console.error('  WARNING: the run was stopped by the spend guard and is incomplete.');
  }
  console.log(file);
}
