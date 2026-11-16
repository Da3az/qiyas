import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { canonicalJson, LOCALE_NORMALISER } from '@qiyas/schema';
import { loadManifest, loadRecord } from '../generator/corpus.ts';
import type { DocumentRecord } from '../generator/manifest.ts';
import { hashValue, shortHash } from '../hash.ts';
import { EVIDENCE_DIR } from '../paths.ts';
import { fitMajorityClass, MAJORITY_CLASS_COST_USD } from '../scoring/baseline.ts';
import { latencySummary, type EvalResult } from '../scoring/eval-result.ts';
import { toDocumentRow } from '../scoring/document-row.ts';
import { judgeOrientation } from '../scoring/localisation.ts';
import {
  aggregate,
  perFieldAccuracy,
  scoreDocument,
  type DocumentScore,
} from '../scoring/score.ts';
import { allSlices, countSliceFigures } from '../scoring/slices.ts';
import { clusterBootstrapCI, naiveBinomialCI } from '../scoring/stats.ts';
import { env } from '../env.ts';

/**
 * The majority-class baseline row.
 *
 * Zero model calls, so this runs with no credential and no spend. It is the
 * control the whole table is read against: it says how many accuracy points
 * are available to a predictor that never looks at the document.
 */

async function loadRecords(): Promise<DocumentRecord[]> {
  const manifest = await loadManifest();
  const records: DocumentRecord[] = [];
  for (const entry of manifest.documents) records.push(await loadRecord(entry.id));
  return records;
}

export async function runMajorityClassBaseline(): Promise<EvalResult> {
  const manifest = await loadManifest();
  const records = await loadRecords();
  const model = fitMajorityClass(records);

  const scores: DocumentScore[] = records.map((record) =>
    scoreDocument({
      documentId: record.spec.id,
      truth: record.truth,
      expectedBoxes: record.boxes,
      prediction: model.prediction,
      // The baseline is scored through the same comparators and the same
      // normaliser as every other row. Scoring the control more leniently
      // would be the easiest possible way to make every model row look good.
      normaliser: LOCALE_NORMALISER,
    }),
  );

  const metrics = aggregate(scores);
  const interval = clusterBootstrapCI(
    scores.map((s) => ({ documentId: s.documentId, repeats: [s.weighted] })),
  );

  let microCorrect = 0;
  let microTotal = 0;
  for (const score of scores) {
    for (const outcome of score.outcomes) {
      microTotal += 1;
      microCorrect += outcome.score;
    }
  }

  return {
    provenance: {
      version: 'majority-class',
      startedAt: new Date().toISOString(),
      // The baseline uses no provider, but the profile hash is still recorded:
      // the row sits in the same table as rows that do, and a reader comparing
      // them needs to know they were scored against the same contract.
      profileHash: hashValue({ baseline: 'majority-class', provider: 'none' }),
      corpusHash: manifest.corpusHash,
      promptHash: hashValue({ prompt: 'none: the baseline never reads the document' }),
      schemaHash: null,
      n: scores.length,
      repeats: 1,
      // No requests, so there is no concurrency. Recorded as zero rather than
      // omitted, because an absent field would look like a missing header.
      concurrency: 0,
      priceAsOf: 'n/a',
      priceEffectiveFrom: 'n/a',
      models: [],
      thinkingLevel: 'n/a',
      mediaResolution: 'n/a',
      seed: manifest.corpusSeed,
      spendCeilingUsd: env().QIYAS_SPEND_CEILING_USD,
      nodeVersion: process.versions.node,
      sdkVersion: 'n/a',
      icuVersion: process.versions.icu ?? 'unknown',
    },
    metrics,
    interval,
    naiveInterval: naiveBinomialCI(microCorrect, microTotal),
    // Zero cost per document: the control makes no calls.
    perDocument: scores.map((s) => toDocumentRow(s, 0)),
    perField: perFieldAccuracy(scores),
    slices: allSlices(scores, manifest.documents),
    orientation: judgeOrientation(scores.map((s) => s.localisation)),
    cost: {
      totalUsd: MAJORITY_CLASS_COST_USD,
      perDocumentUsd: MAJORITY_CLASS_COST_USD,
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
    },
    latency: {
      modelMs: latencySummary([]),
      documentsPerMinute: null,
      rateLimitedRequests: 0,
      timedOutRequests: 0,
      timeoutMs: env().QIYAS_REQUEST_TIMEOUT_MS,
    },
    outcomes: { byOutcome: {}, canaryFailures: 0 },
  };
}

function pct(x: number): string {
  return `${(x * 100).toFixed(1)}%`;
}

if (import.meta.main) {
  const result = await runMajorityClassBaseline();
  await mkdir(EVIDENCE_DIR, { recursive: true });
  const file = path.join(EVIDENCE_DIR, 'majority-class.json');
  await writeFile(file, `${canonicalJson(result)}\n`, 'utf8');

  console.log('majority-class baseline — zero model calls');
  console.log(
    `  corpus          ${shortHash(result.provenance.corpusHash)}  n=${result.metrics.n}`,
  );
  console.log(
    `  field accuracy  ${pct(result.metrics.fieldAccuracy)}  +/- ${result.interval.halfWidthPoints.toFixed(1)} points (cluster bootstrap)`,
  );
  console.log(
    `                  the naive interval would be +/- ${result.naiveInterval.halfWidthPoints.toFixed(1)} points`,
  );
  console.log(`  unweighted      ${pct(result.metrics.unweightedFieldAccuracy)}`);
  console.log(`  micro           ${pct(result.metrics.microFieldAccuracy)}`);
  console.log(`  hallucination   ${pct(result.metrics.hallucinationRate)}`);
  console.log(`  omission        ${pct(result.metrics.omissionRate)}`);
  console.log(`  plausible subs  ${pct(result.metrics.plausibleSubstitutionRate)}`);
  console.log(
    `  localisation    ${pct(result.metrics.localisationAccuracy)}  mean IoU ${result.metrics.meanIou.toFixed(3)}`,
  );
  console.log(`  cost            $0.00`);
  console.log('');
  console.log('  per field:');
  for (const [field, value] of Object.entries(result.perField)) {
    console.log(`    ${field.padEnd(20)} ${pct(value.accuracy)}`);
  }
  console.log('');
  console.log(`  ${countSliceFigures(result.slices)} slice figures published ungated`);
  console.log(`  by language:`);
  for (const slice of result.slices.language) {
    console.log(
      `    ${slice.value.padEnd(6)} n=${String(slice.n).padStart(3)}  ${pct(slice.metrics.fieldAccuracy)} +/- ${slice.interval.halfWidthPoints.toFixed(1)}`,
    );
  }
  console.log(`  by difficulty:`);
  for (const slice of result.slices.difficulty) {
    console.log(
      `    ${slice.value.padEnd(9)} n=${String(slice.n).padStart(3)}  ${pct(slice.metrics.fieldAccuracy)} +/- ${slice.interval.halfWidthPoints.toFixed(1)}${slice.underpowered ? '  (underpowered)' : ''}`,
    );
  }
  console.log('');
  console.log(file);
}
