import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { canonicalJson } from '@qiyas/schema';
import { loadManifest, loadRecord } from '../generator/corpus.ts';
import { Prng } from '../generator/prng.ts';
import { CORPUS_SEED } from '../generator/corpus-spec.ts';
import { shortHash } from '../hash.ts';
import { EVIDENCE_DIR } from '../paths.ts';
import { GATED_METRICS, type PilotVariances } from '../gate/gate.ts';
import { toDocumentRow } from '../scoring/document-row.ts';
import { scoreDocument } from '../scoring/score.ts';
import {
  decomposeVariance,
  requiredDocuments,
  standardError,
  type DocumentObservation,
} from '../scoring/stats.ts';
import { runEval } from '../run/runner.ts';
import { versionById } from '../versions/index.ts';

/**
 * The variance pilot.
 *
 * **N cannot be computed without a variance estimate, which is why this
 * exists.** Choosing a corpus size by feel and then quoting a confidence
 * interval from it is circular: the interval describes the choice rather than
 * the measurement.
 *
 * ~30 documents x 10 repeats. The repeats estimate within-document variance;
 * the spread across documents, with the within component removed, estimates
 * between-document variance. Those two numbers then decide both the sample
 * size for a published row and the gate's threshold for practical
 * significance.
 *
 * The estimates are produced **per gated metric**. One number cannot serve all
 * four: accuracy is a proportion and cost is in dollars, and a threshold has
 * to carry the units of the thing it is thresholding.
 */

export const PILOT_DOCUMENTS = 30;
export const PILOT_REPEATS = 10;

/** A seed of its own, so the pilot subset is stable and independent. */
const PILOT_SEED = (CORPUS_SEED ^ 0x9_1_10_7a) >>> 0;

export interface PilotReport {
  version: string;
  corpusHash: string;
  documents: number;
  repeats: number;
  variances: PilotVariances;
  /** Documents needed for a +/-2 point interval on accuracy, at one repeat. */
  requiredDocumentsFor2Points: number;
  /** Standard error of accuracy at the full corpus size. */
  standardErrorAtFullCorpus: number;
  totalCostUsd: number;
  startedAt: string;
}

function parseFlag(argv: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const versionId = parseFlag(argv, 'version') ?? 'v2';
  const version = versionById(versionId);

  const manifest = await loadManifest();
  const rng = new Prng(PILOT_SEED);
  const subset = rng
    .shuffled([...manifest.documents])
    .slice(0, PILOT_DOCUMENTS)
    .map((d) => d.id)
    .sort();

  console.log(
    `pilot: ${version.label}, ${subset.length} documents x ${PILOT_REPEATS} repeats = ${subset.length * PILOT_REPEATS} calls`,
  );

  const outcome = await runEval({
    version,
    documentIds: subset,
    repeats: PILOT_REPEATS,
    onProgress: (done, total) => {
      if (done % 10 === 0 || done === total) process.stdout.write(`\r  ${done}/${total}   `);
    },
  });
  process.stdout.write('\n');

  // Per-metric observations: one series per document, one entry per repeat.
  const perMetric = new Map<string, DocumentObservation[]>();
  for (const metric of GATED_METRICS) perMetric.set(metric.id, []);

  const costByDocumentRepeat = new Map<string, number[]>();
  for (const call of outcome.calls) {
    const list = costByDocumentRepeat.get(`${call.documentId}:${call.repeat}`) ?? [];
    list.push(call.costUsd);
    costByDocumentRepeat.set(`${call.documentId}:${call.repeat}`, list);
  }

  for (const result of outcome.results) {
    const record = await loadRecord(result.entry.id);
    const rows = result.attempts.map((attempt, index) => {
      const score = scoreDocument({
        documentId: result.entry.id,
        truth: record.truth,
        expectedBoxes: record.boxes,
        prediction: attempt.output ?? emptyPrediction(),
        normaliser: version.normaliser,
      });
      const cost = (costByDocumentRepeat.get(`${result.entry.id}:${index + 1}`) ?? []).reduce(
        (a, b) => a + b,
        0,
      );
      return toDocumentRow(score, cost);
    });

    for (const metric of GATED_METRICS) {
      perMetric.get(metric.id)?.push({
        documentId: result.entry.id,
        repeats: rows.map((row) => metric.value(row)),
      });
    }
  }

  const variances: PilotVariances = {};
  for (const metric of GATED_METRICS) {
    const observations = perMetric.get(metric.id) ?? [];
    variances[metric.id] = decomposeVariance(observations);
  }

  const accuracy = variances.fieldAccuracy;
  if (accuracy === undefined) throw new Error('the pilot produced no accuracy variance estimate');

  const report: PilotReport = {
    version: versionId,
    corpusHash: manifest.corpusHash,
    documents: subset.length,
    repeats: PILOT_REPEATS,
    variances,
    requiredDocumentsFor2Points: requiredDocuments(accuracy, 0.02, 1),
    standardErrorAtFullCorpus: standardError(accuracy, manifest.documents.length, 1),
    totalCostUsd: outcome.spentUsd,
    startedAt: outcome.provenance.startedAt,
  };

  await mkdir(EVIDENCE_DIR, { recursive: true });
  const file = path.join(EVIDENCE_DIR, 'pilot.json');
  await writeFile(file, `${canonicalJson(report)}\n`, 'utf8');

  console.log(`pilot on corpus ${shortHash(manifest.corpusHash)}`);
  for (const metric of GATED_METRICS) {
    const v = variances[metric.id];
    if (v === undefined) continue;
    console.log(
      `  ${metric.label.padEnd(20)} within ${v.within.toExponential(2)}  between ${v.between.toExponential(2)}  ICC ${v.icc.toFixed(3)}`,
    );
  }
  console.log('');
  console.log(
    `  intra-document correlation on accuracy is ${accuracy.icc.toFixed(3)}: ` +
      (accuracy.icc > 0.7
        ? 'repeats tell you very little that is new, so the only lever on the interval is more documents.'
        : 'repeats carry real information, so a few of them are worth their cost.'),
  );
  console.log(
    `  documents needed for a +/-2 point interval at one repeat: ${report.requiredDocumentsFor2Points}`,
  );
  console.log(
    `  standard error at the full ${manifest.documents.length}-document corpus: ${(report.standardErrorAtFullCorpus * 100).toFixed(2)} points`,
  );
  console.log(`  pilot cost: $${report.totalCostUsd.toFixed(4)}`);
  console.log(file);
}

function emptyPrediction() {
  const fields = [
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
  ];
  return {
    ...Object.fromEntries(fields.map((f) => [f, null])),
    fees: [],
    boxes: Object.fromEntries(fields.map((f) => [f, null])),
  } as unknown as Parameters<typeof scoreDocument>[0]['prediction'];
}
