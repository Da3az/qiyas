import { Prng } from '../generator/prng.ts';

/**
 * The statistics, done at the level the rest of the project claims to hold
 * itself to.
 *
 * **The independent unit is the document.** Not the field, and not the repeat.
 * Three consequences follow, and getting any of them wrong produces a number
 * that looks more precise than it is:
 *
 * 1. Repeating one document N times estimates only *within-document* variance.
 *    It cannot reduce *between-document* variance, which dominates the
 *    published figure — so "we ran it ten times" is not a confidence interval.
 *
 * 2. Fields within a document are strongly correlated: one bad scan fails all
 *    of them at once. Treating N x documents x fields scores as independent
 *    gives a wildly optimistic interval. Reporting +/-0.4 points where the
 *    honest figure is +/-4 would discredit every number in the table, so the
 *    naive interval is computed here *only* in order to publish the gap.
 *
 * 3. N cannot be chosen without a variance estimate, which is why there is a
 *    pilot: ~30 documents x 10 repeats, estimate the within-document variance
 *    and the intra-document correlation, then solve for N.
 */

// ---------------------------------------------------------------------------
// Basics
// ---------------------------------------------------------------------------

export function mean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

/** Sample variance, Bessel-corrected. */
export function variance(xs: readonly number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return xs.reduce((sum, x) => sum + (x - m) ** 2, 0) / (xs.length - 1);
}

export function quantile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  if (sorted.length === 1) return sorted[0] ?? Number.NaN;
  const index = (sorted.length - 1) * p;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;
  return (sorted[lower] ?? 0) * (1 - weight) + (sorted[upper] ?? 0) * weight;
}

export interface Interval {
  point: number;
  lower: number;
  upper: number;
  /** Half-width in percentage points, which is how the README reports it. */
  halfWidthPoints: number;
  method: string;
  n: number;
}

// ---------------------------------------------------------------------------
// Cluster bootstrap
// ---------------------------------------------------------------------------

/** One document's contribution: its score, plus the repeats behind it. */
export interface DocumentObservation {
  documentId: string;
  /** One entry per repeat. A single-pass run has one. */
  repeats: number[];
}

export const BOOTSTRAP_ITERATIONS = 10_000;
export const BOOTSTRAP_SEED = 0x6b_00_75_21;

/** Standard normal quantile at 95%. Every interval here is a 95% interval. */
const Z_95 = 1.959964;

/**
 * Cluster bootstrap, resampling **documents** with replacement.
 *
 * Each resample draws N documents from the N observed, keeping each drawn
 * document's repeats together. That is what makes the interval honest: a
 * document's fields and its repeats travel as one unit, so their correlation
 * is preserved rather than being averaged away.
 *
 * Deterministic: the resampling uses the project's own pinned generator, so a
 * published interval is reproducible even though the model's outputs are not.
 */
export function clusterBootstrapCI(
  observations: readonly DocumentObservation[],
  options: { iterations?: number; alpha?: number; seed?: number } = {},
): Interval {
  const iterations = options.iterations ?? BOOTSTRAP_ITERATIONS;
  const alpha = options.alpha ?? 0.05;
  const n = observations.length;
  const documentMeans = observations.map((o) => mean(o.repeats));
  const point = mean(documentMeans);

  if (n < 2) {
    return {
      point,
      lower: Number.NaN,
      upper: Number.NaN,
      halfWidthPoints: Number.NaN,
      method: 'cluster bootstrap (too few documents)',
      n,
    };
  }

  const rng = new Prng(options.seed ?? BOOTSTRAP_SEED);
  const replicates = new Array<number>(iterations);
  for (let i = 0; i < iterations; i += 1) {
    let total = 0;
    for (let j = 0; j < n; j += 1) {
      total += documentMeans[rng.intBetween(0, n - 1)] ?? 0;
    }
    replicates[i] = total / n;
  }
  replicates.sort((a, b) => a - b);

  const lower = quantile(replicates, alpha / 2);
  const upper = quantile(replicates, 1 - alpha / 2);
  return {
    point,
    lower,
    upper,
    halfWidthPoints: ((upper - lower) / 2) * 100,
    method: `cluster bootstrap over documents, ${iterations} resamples`,
    n,
  };
}

/**
 * The interval you get by pretending every field comparison is independent.
 *
 * Computed **only** so the gap can be published. It is the number a reader
 * would arrive at from a bare correct-over-total, and showing it beside the
 * cluster bootstrap is the clearest way to make the point that an interval
 * computed this way is not a measure of anything.
 */
export function naiveBinomialCI(correct: number, total: number): Interval {
  if (total === 0) {
    return { point: 0, lower: 0, upper: 0, halfWidthPoints: 0, method: 'naive binomial', n: 0 };
  }
  const p = correct / total;
  const se = Math.sqrt((p * (1 - p)) / total);
  return {
    point: p,
    lower: Math.max(0, p - Z_95 * se),
    upper: Math.min(1, p + Z_95 * se),
    halfWidthPoints: Z_95 * se * 100,
    method: 'naive binomial, treating every field comparison as independent',
    n: total,
  };
}

// ---------------------------------------------------------------------------
// Variance decomposition and sample size
// ---------------------------------------------------------------------------

export interface VarianceEstimate {
  /** Mean within-document variance across repeats. */
  within: number;
  /** Between-document variance, with the within component removed. */
  between: number;
  /**
   * Intra-document correlation: the share of total variance that is
   * between-document. Near 1 means repeats tell you almost nothing new and
   * the only way to tighten the interval is more documents.
   */
  icc: number;
  documents: number;
  repeatsPerDocument: number;
}

/**
 * Decompose variance from the pilot.
 *
 * `between` subtracts `within / R` because the variance of the observed
 * document means already contains a within-document component — the mean of R
 * repeats still wobbles. Omitting that subtraction inflates the
 * between-document estimate and, through it, the required N.
 */
export function decomposeVariance(observations: readonly DocumentObservation[]): VarianceEstimate {
  const usable = observations.filter((o) => o.repeats.length >= 2);
  const repeatsPerDocument = usable.length === 0 ? 0 : mean(usable.map((o) => o.repeats.length));
  const within = usable.length === 0 ? 0 : mean(usable.map((o) => variance(o.repeats)));
  const documentMeans = observations.map((o) => mean(o.repeats));
  const observedBetween = variance(documentMeans);
  const between = Math.max(
    0,
    observedBetween - (repeatsPerDocument > 0 ? within / repeatsPerDocument : 0),
  );
  const total = between + within;
  return {
    within,
    between,
    icc: total === 0 ? 0 : between / total,
    documents: observations.length,
    repeatsPerDocument,
  };
}

/**
 * Standard error of the overall mean, for a given design.
 *
 * `sqrt(between/N + within/(N*R))`. The second term is the only one repeats
 * touch, and it is divided by N as well — which is the formal statement of why
 * repeating one document many times cannot buy a tighter interval.
 */
export function standardError(
  estimate: VarianceEstimate,
  documents: number,
  repeats: number,
): number {
  if (documents <= 0 || repeats <= 0) return Number.NaN;
  return Math.sqrt(estimate.between / documents + estimate.within / (documents * repeats));
}

/**
 * Documents needed for a target interval half-width, at a given repeat count.
 *
 * Solving `1.96 * sqrt(between/N + within/(N*R)) <= h` for N. There is a floor
 * on what repeats can achieve: as R grows the second term vanishes and N is
 * governed entirely by between-document variance, so beyond a handful of
 * repeats the only lever is more documents.
 */
export function requiredDocuments(
  estimate: VarianceEstimate,
  targetHalfWidth: number,
  repeats = 1,
): number {
  if (targetHalfWidth <= 0) return Number.POSITIVE_INFINITY;
  const perDocumentVariance = estimate.between + estimate.within / repeats;
  return Math.ceil((Z_95 ** 2 * perDocumentVariance) / targetHalfWidth ** 2);
}

// ---------------------------------------------------------------------------
// Paired comparison
// ---------------------------------------------------------------------------

export interface PairedObservation {
  documentId: string;
  baseline: number;
  candidate: number;
}

/**
 * Paired bootstrap on the per-document difference.
 *
 * Pairing eliminates between-document variance entirely: the same document is
 * on both sides, so whatever makes it hard cancels. At the same N and the same
 * spend this gives several times the power of comparing two independent
 * intervals, which is why the regression gate is paired rather than being a
 * floor on an absolute metric.
 */
export function pairedBootstrapCI(
  pairs: readonly PairedObservation[],
  options: { iterations?: number; alpha?: number; seed?: number } = {},
): Interval {
  const differences = pairs.map((p) => p.candidate - p.baseline);
  return clusterBootstrapCI(
    pairs.map((p, i) => ({ documentId: p.documentId, repeats: [differences[i] ?? 0] })),
    options,
  );
}

export interface McNemarResult {
  /** Baseline correct, candidate wrong. */
  baselineOnly: number;
  /** Candidate correct, baseline wrong. */
  candidateOnly: number;
  /** Both correct or both wrong; carries no information about the difference. */
  concordant: number;
  pValue: number;
  method: string;
}

function logGamma(x: number): number {
  // Lanczos approximation, g = 7, n = 9.
  const coefficients = [
    0.999_999_999_999_809_93, 676.520_368_121_885_1, -1259.139_216_722_402_8,
    771.323_428_777_653_13, -176.615_029_162_140_6, 12.507_343_278_686_905,
    -0.138_571_095_265_720_12, 9.984_369_578_019_572e-6, 1.505_632_735_149_311_6e-7,
  ];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  const z = x - 1;
  let a = coefficients[0] ?? 0;
  const t = z + 7.5;
  for (let i = 1; i < coefficients.length; i += 1) a += (coefficients[i] ?? 0) / (z + i);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

function binomialPmf(k: number, n: number, p: number): number {
  const logCoefficient = logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
  return Math.exp(logCoefficient + k * Math.log(p) + (n - k) * Math.log(1 - p));
}

/**
 * McNemar's test on per-field agreement, using the **exact** binomial form.
 *
 * The chi-square approximation with a continuity correction is the version
 * usually quoted, but it is unreliable when the discordant count is small —
 * which is exactly the regime a regression gate lives in, because a good
 * change moves a handful of fields. The exact test costs nothing here.
 *
 * Only discordant pairs carry information: a field both versions got right
 * says nothing about which is better. That is also why the gate is paired.
 */
export function mcnemar(
  baselineOnly: number,
  candidateOnly: number,
  concordant = 0,
): McNemarResult {
  const discordant = baselineOnly + candidateOnly;
  if (discordant === 0) {
    return {
      baselineOnly,
      candidateOnly,
      concordant,
      pValue: 1,
      method: 'exact binomial (no discordant pairs)',
    };
  }
  const smaller = Math.min(baselineOnly, candidateOnly);
  let tail = 0;
  for (let k = 0; k <= smaller; k += 1) tail += binomialPmf(k, discordant, 0.5);
  return {
    baselineOnly,
    candidateOnly,
    concordant,
    pValue: Math.min(1, 2 * tail),
    method: 'exact binomial (McNemar)',
  };
}

// ---------------------------------------------------------------------------
// Multiplicity
// ---------------------------------------------------------------------------

export interface HolmResult<T> {
  item: T;
  pValue: number;
  /** The level this test is compared against after correction. */
  adjustedAlpha: number;
  rejected: boolean;
}

/**
 * Holm-Bonferroni step-down correction.
 *
 * Gating four metrics across two languages and five difficulty tags would be
 * about thirty-five simultaneous tests; at a 5% level that is one or two
 * spurious trips per pull request forever, with no bug present. The gate
 * therefore tests few metrics and corrects them, and reports the slices
 * ungated.
 *
 * Holm rather than plain Bonferroni because it is uniformly more powerful and
 * controls the same family-wise error rate — there is no reason to take the
 * weaker option.
 */
export function holm<T>(
  tests: ReadonlyArray<{ item: T; pValue: number }>,
  alpha = 0.05,
): HolmResult<T>[] {
  const ordered = [...tests]
    .map((t, index) => ({ ...t, index }))
    .sort((a, b) => a.pValue - b.pValue);
  const m = ordered.length;
  const results: Array<HolmResult<T> & { index: number }> = [];
  let stillRejecting = true;

  for (let i = 0; i < m; i += 1) {
    const entry = ordered[i];
    if (entry === undefined) continue;
    const adjustedAlpha = alpha / (m - i);
    // Step-down: once a test fails to reject, every larger p-value is accepted
    // too. Testing each independently against its own level would not control
    // the family-wise error rate.
    if (stillRejecting && entry.pValue > adjustedAlpha) stillRejecting = false;
    results.push({
      item: entry.item,
      pValue: entry.pValue,
      adjustedAlpha,
      rejected: stillRejecting,
      index: entry.index,
    });
  }

  return results
    .sort((a, b) => a.index - b.index)
    .map(({ item, pValue, adjustedAlpha, rejected }) => ({
      item,
      pValue,
      adjustedAlpha,
      rejected,
    }));
}

/** Family-wise error rate of an *uncorrected* family, for the documentation. */
export function uncorrectedFamilyWiseErrorRate(tests: number, alpha = 0.05): number {
  return 1 - (1 - alpha) ** tests;
}
