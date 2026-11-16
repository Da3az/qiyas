import { Prng } from '../generator/prng.ts';
import type { DocumentRow, EvalResult } from '../scoring/eval-result.ts';
import { holm, mcnemar, mean, type VarianceEstimate } from '../scoring/stats.ts';

/**
 * The regression gate.
 *
 * Four decisions shape it, and each one is a place the obvious choice is
 * wrong:
 *
 * **Paired, not a floor on an absolute metric.** The same documents are on
 * both sides, so whatever makes a document hard cancels. Pairing eliminates
 * between-document variance entirely and buys several times the statistical
 * power at the same N and the same spend. A floor on an absolute metric is the
 * weakest possible test: it either trips on ordinary run-to-run variation or
 * sits so low it catches nothing.
 *
 * **Few metrics gated, many slices reported.** Gating four metrics across two
 * languages and five difficulty tags would be about thirty-five simultaneous
 * tests. At a 5% level that is one or two spurious trips per pull request,
 * forever, with no bug present — a bug shipped on purpose. Four metrics are
 * gated; the thirty-odd slice figures are published ungated.
 *
 * **Corrected for multiplicity.** Four tests at an uncorrected 5% carry an
 * 18.5% family-wise error rate. Holm, not plain Bonferroni: uniformly more
 * powerful at the same family-wise rate, so there is no reason to take the
 * weaker option.
 *
 * **Significance is necessary but not sufficient.** A statistically certain
 * 0.1-point regression should not fail a build. The gate also requires the
 * regression to exceed a *minimum detectable effect* derived from the pilot's
 * variance estimate at the run's N — a threshold computed from measurement,
 * not chosen by feel.
 *
 * If the gate trips spuriously, that is a statistics bug. Fix the statistics.
 * Never silently loosen the threshold.
 */

export const GATE_ALPHA = 0.05;
export const GATE_BOOTSTRAP_ITERATIONS = 10_000;
const GATE_SEED = 0x9a_7e_01_11;

export type GatedMetricId =
  'fieldAccuracy' | 'hallucinationRate' | 'omissionRate' | 'costPerDocument';

interface GatedMetric {
  id: GatedMetricId;
  label: string;
  /** Whether a larger value is an improvement. */
  higherIsBetter: boolean;
  /** Per-document value, so the comparison can be paired. */
  value: (row: DocumentRow) => number;
}

/**
 * The four gated metrics.
 *
 * Localisation, the per-field table and every slice are deliberately absent.
 * They are reported on every run and read by a human; adding them here would
 * buy no protection and would cost a spurious trip every few pull requests.
 */
export const GATED_METRICS: readonly GatedMetric[] = [
  {
    id: 'fieldAccuracy',
    label: 'field accuracy',
    higherIsBetter: true,
    value: (row) => row.weighted,
  },
  {
    id: 'hallucinationRate',
    label: 'hallucination rate',
    higherIsBetter: false,
    value: (row) =>
      row.fabricationOpportunities === 0 ? 0 : row.fabricated / row.fabricationOpportunities,
  },
  {
    id: 'omissionRate',
    label: 'omission rate',
    higherIsBetter: false,
    value: (row) => (row.presentFields === 0 ? 0 : row.omitted / row.presentFields),
  },
  {
    id: 'costPerDocument',
    label: 'cost per document',
    higherIsBetter: false,
    value: (row) => row.costUsd,
  },
];

export interface MetricComparison {
  id: GatedMetricId;
  label: string;
  baseline: number;
  candidate: number;
  /** Signed so that a negative delta is always a regression. */
  delta: number;
  /** One-sided bootstrap p-value for the regression direction. */
  pValue: number;
  /** The pilot-derived effect this run can resolve, or null without a pilot. */
  minimumDetectableEffect: number | null;
  /** Significant after the Holm correction, regardless of practical size. */
  significant: boolean;
  /** Significant *and* larger than the pilot-derived threshold. Blocks a build. */
  regressed: boolean;
  adjustedAlpha: number;
  n: number;
}

export interface GateReport {
  /** Documents present in both runs. The gate compares only those. */
  pairedDocuments: number;
  baselineOnly: string[];
  candidateOnly: string[];
  comparisons: MetricComparison[];
  /** True when no pilot was supplied: the gate reports but does not block. */
  advisoryOnly: boolean;
  /** McNemar on per-field agreement, reported beside the bootstrap. */
  mcnemar: { baselineOnly: number; candidateOnly: number; pValue: number };
  passed: boolean;
  /** The family-wise error rate the correction controls. */
  familyWiseErrorRate: number;
  notes: string[];
}

/**
 * One-sided paired bootstrap p-value for "the candidate is worse".
 *
 * Resamples documents, not differences-as-independent-observations, for the
 * same reason every other interval here does: the document is the independent
 * unit. The p-value is the fraction of resampled mean differences that land on
 * the non-regressed side, which is the bootstrap analogue of a one-sided test.
 */
function pairedRegressionPValue(differences: readonly number[]): number {
  const n = differences.length;
  if (n < 2) return 1;
  const rng = new Prng(GATE_SEED);
  let notWorse = 0;
  for (let i = 0; i < GATE_BOOTSTRAP_ITERATIONS; i += 1) {
    let total = 0;
    for (let j = 0; j < n; j += 1) total += differences[rng.intBetween(0, n - 1)] ?? 0;
    if (total / n >= 0) notWorse += 1;
  }
  return notWorse / GATE_BOOTSTRAP_ITERATIONS;
}

/**
 * The smallest regression worth failing a build over.
 *
 * Derived from the **pilot's** variance estimate, never from this run's own
 * numbers: `1.96 · sd / √n`.
 *
 * Returns null when no pilot has been run, and the gate then refuses to block.
 * The first version of this function fell back to the spread of the observed
 * differences, which looked reasonable and was wrong in both directions: a
 * noisy metric sets itself a bar it can always clear, and a *noiseless* one —
 * every document regressing by exactly the same hair — sets itself a bar of
 * zero and fails the build on a rounding difference. A threshold has to come
 * from a measurement of variance, not from the comparison it is judging.
 */
function minimumDetectableEffect(
  differences: readonly number[],
  pilot: VarianceEstimate | undefined,
): number | null {
  const n = differences.length;
  if (n === 0 || pilot === undefined) return null;
  return (1.959_964 * Math.sqrt(pilot.within + pilot.between)) / Math.sqrt(n);
}

/**
 * Pilot variance, **per gated metric**.
 *
 * One estimate cannot serve all four: accuracy is a proportion, cost is in
 * dollars. The first version of this used a single estimate for everything,
 * which set the cost threshold at roughly three cents per document — wide
 * enough to wave through a doubling of the bill. A threshold has to carry the
 * units of the thing it is thresholding.
 *
 * A metric with no entry is reported but cannot block.
 */
export type PilotVariances = Partial<Record<GatedMetricId, VarianceEstimate>>;

export interface GateOptions {
  /** Per-metric variance estimates from the Phase 4 pilot. */
  pilot?: PilotVariances;
  alpha?: number;
}

export function runGate(
  baseline: EvalResult,
  candidate: EvalResult,
  options: GateOptions = {},
): GateReport {
  const alpha = options.alpha ?? GATE_ALPHA;
  const notes: string[] = [];

  const baselineById = new Map(baseline.perDocument.map((r) => [r.documentId, r]));
  const candidateById = new Map(candidate.perDocument.map((r) => [r.documentId, r]));

  const pairedIds = [...baselineById.keys()].filter((id) => candidateById.has(id)).sort();
  const baselineOnly = [...baselineById.keys()].filter((id) => !candidateById.has(id)).sort();
  const candidateOnly = [...candidateById.keys()].filter((id) => !baselineById.has(id)).sort();

  if (baseline.provenance.corpusHash !== candidate.provenance.corpusHash) {
    // A different corpus makes the comparison meaningless, not merely noisy:
    // the documents on the two sides are not the same documents.
    notes.push(
      `corpus hash differs (${baseline.provenance.corpusHash.slice(0, 12)} vs ${candidate.provenance.corpusHash.slice(0, 12)}). A paired comparison across different corpora is not a comparison.`,
    );
  }
  if (baselineOnly.length > 0 || candidateOnly.length > 0) {
    notes.push(
      `${baselineOnly.length} document(s) only in the baseline and ${candidateOnly.length} only in the candidate; the gate compares the ${pairedIds.length} present in both.`,
    );
  }
  const metricsWithoutPilot = GATED_METRICS.filter((m) => options.pilot?.[m.id] === undefined).map(
    (m) => m.label,
  );
  if (metricsWithoutPilot.length === GATED_METRICS.length) {
    notes.push(
      'ADVISORY ONLY: no pilot variance estimates were supplied, so there is no threshold for practical significance and the gate will not block. Significance is still reported. Run the pilot to get a blocking gate with thresholds derived from measurement.',
    );
  } else if (metricsWithoutPilot.length > 0) {
    notes.push(
      `no pilot estimate for ${metricsWithoutPilot.join(', ')}; those metrics are reported but cannot block.`,
    );
  }

  const tests: Array<{ item: MetricComparison; pValue: number }> = [];

  for (const metric of GATED_METRICS) {
    const differences: number[] = [];
    let baselineTotal = 0;
    let candidateTotal = 0;

    for (const id of pairedIds) {
      const b = baselineById.get(id);
      const c = candidateById.get(id);
      if (b === undefined || c === undefined) continue;
      const bv = metric.value(b);
      const cv = metric.value(c);
      baselineTotal += bv;
      candidateTotal += cv;
      // Signed so a negative difference is always a regression, whichever
      // direction the raw metric improves in.
      differences.push(metric.higherIsBetter ? cv - bv : bv - cv);
    }

    const n = differences.length;
    const pValue = pairedRegressionPValue(differences);
    const mde = minimumDetectableEffect(differences, options.pilot?.[metric.id]);

    tests.push({
      item: {
        id: metric.id,
        label: metric.label,
        baseline: n === 0 ? 0 : baselineTotal / n,
        candidate: n === 0 ? 0 : candidateTotal / n,
        delta: mean(differences),
        pValue,
        minimumDetectableEffect: mde,
        // Both filled in after the correction.
        significant: false,
        regressed: false,
        adjustedAlpha: alpha,
        n,
      },
      pValue,
    });
  }

  const corrected = holm(tests, alpha);
  const comparisons = corrected.map(({ item, adjustedAlpha, rejected }) => ({
    ...item,
    adjustedAlpha,
    significant: rejected,
    // Significant *and* larger than the pilot-derived threshold. A
    // statistically certain 0.1-point regression is not a reason to fail a
    // build, and without a pilot there is no honest threshold at all.
    regressed:
      rejected &&
      item.minimumDetectableEffect !== null &&
      -item.delta > item.minimumDetectableEffect,
  }));

  // McNemar on per-field agreement, reported beside the bootstrap rather than
  // instead of it: it answers a different question — whether the *set* of
  // fields each version gets right has shifted — and it is exact, so it stays
  // trustworthy at the small discordant counts a gate lives in.
  let fieldBaselineOnly = 0;
  let fieldCandidateOnly = 0;
  for (const id of pairedIds) {
    const b = baselineById.get(id);
    const c = candidateById.get(id);
    if (b === undefined || c === undefined) continue;
    for (const [field, baselineCorrect] of Object.entries(b.fieldCorrect)) {
      const candidateCorrect = c.fieldCorrect[field];
      if (candidateCorrect === undefined) continue;
      if (baselineCorrect && !candidateCorrect) fieldBaselineOnly += 1;
      if (!baselineCorrect && candidateCorrect) fieldCandidateOnly += 1;
    }
  }
  const fieldTest = mcnemar(fieldBaselineOnly, fieldCandidateOnly);

  return {
    pairedDocuments: pairedIds.length,
    baselineOnly,
    candidateOnly,
    comparisons,
    advisoryOnly: metricsWithoutPilot.length === GATED_METRICS.length,
    mcnemar: {
      baselineOnly: fieldBaselineOnly,
      candidateOnly: fieldCandidateOnly,
      pValue: fieldTest.pValue,
    },
    passed: !comparisons.some((c) => c.regressed),
    // Holm controls the family-wise rate at alpha. Stated explicitly because
    // the number a reader cares about is what the *family* of tests carries,
    // not what one test carries.
    familyWiseErrorRate: alpha,
    notes,
  };
}

export function formatGateReport(report: GateReport): string {
  const lines: string[] = [];
  lines.push(`| metric | baseline | candidate | delta | p | gate |`);
  lines.push(`| --- | --- | --- | --- | --- | --- |`);
  for (const c of report.comparisons) {
    const fmt = (v: number) =>
      c.id === 'costPerDocument' ? `$${v.toFixed(5)}` : `${(v * 100).toFixed(2)}%`;
    const delta =
      c.id === 'costPerDocument' ? `$${c.delta.toFixed(5)}` : `${(c.delta * 100).toFixed(2)} pts`;
    const status = c.regressed
      ? '**REGRESSED**'
      : c.significant
        ? 'significant, below threshold'
        : 'ok';
    lines.push(
      `| ${c.label} | ${fmt(c.baseline)} | ${fmt(c.candidate)} | ${delta} | ${c.pValue.toFixed(4)} | ${status} |`,
    );
  }
  lines.push('');
  lines.push(
    `Paired on ${report.pairedDocuments} documents. Four metrics gated at Holm-corrected ` +
      `alpha, family-wise error rate ${report.familyWiseErrorRate}. Slices are reported ungated.`,
  );
  lines.push(
    `McNemar on per-field agreement: ${report.mcnemar.baselineOnly} fields the baseline got right and the candidate did not, ` +
      `${report.mcnemar.candidateOnly} the other way, p = ${report.mcnemar.pValue.toFixed(4)}.`,
  );
  for (const note of report.notes) lines.push(`\n> ${note}`);
  return lines.join('\n');
}
