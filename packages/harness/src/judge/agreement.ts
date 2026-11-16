import { Prng } from '../generator/prng.ts';
import { quantile, type Interval } from '../scoring/stats.ts';

/**
 * Agreement between a judge and a human annotator.
 *
 * **Raw percent agreement alone is the known antipattern.** A judge that says
 * "pass" on everything matches a human who also passes 80 of 100 — and has a
 * chance-corrected agreement of exactly zero. Published work repeatedly finds
 * exact-match agreement overstating the chance-corrected figure by tens of
 * percentage points. In a project whose selling point is validating
 * measurement, a bare percentage would be the single most damaging line in the
 * repository.
 *
 * So three numbers are always reported together, and the code makes it
 * awkward to report one without the others:
 *
 * - **raw agreement**, because it is what people expect to see
 * - **a chance-corrected statistic**, because raw agreement is not one
 * - **the label base rate**, because it is what makes the first two
 *   interpretable — and what makes an all-pass judge obvious at a glance
 */

export type Label = 'pass' | 'fail';

export interface RatingPair {
  /** Which item was rated, for the bootstrap to resample on. */
  itemId: string;
  human: Label;
  judge: Label;
  /** Optional grouping, for disaggregation. */
  stratum?: string;
}

export interface ConfusionMatrix {
  /** Both said pass. */
  bothPass: number;
  /** Human pass, judge fail. */
  humanOnly: number;
  /** Human fail, judge pass. */
  judgeOnly: number;
  /** Both said fail. */
  bothFail: number;
  n: number;
}

export function confusion(pairs: readonly RatingPair[]): ConfusionMatrix {
  let bothPass = 0;
  let humanOnly = 0;
  let judgeOnly = 0;
  let bothFail = 0;
  for (const p of pairs) {
    if (p.human === 'pass' && p.judge === 'pass') bothPass += 1;
    else if (p.human === 'pass') humanOnly += 1;
    else if (p.judge === 'pass') judgeOnly += 1;
    else bothFail += 1;
  }
  return { bothPass, humanOnly, judgeOnly, bothFail, n: pairs.length };
}

export function rawAgreement(m: ConfusionMatrix): number {
  return m.n === 0 ? 0 : (m.bothPass + m.bothFail) / m.n;
}

/**
 * Cohen's kappa.
 *
 * Chance agreement is estimated from each rater's own marginal rate, which is
 * the source of its well-known weakness: under heavy label imbalance the
 * expected-agreement term approaches the observed one, and kappa collapses
 * toward zero even when the raters agree on almost everything. That is the
 * kappa paradox, and it is why AC1 is reported beside it rather than instead
 * of it.
 */
export function cohensKappa(m: ConfusionMatrix): number {
  const { n } = m;
  if (n === 0) return Number.NaN;
  const po = rawAgreement(m);
  const humanPass = (m.bothPass + m.humanOnly) / n;
  const judgePass = (m.bothPass + m.judgeOnly) / n;
  const pe = humanPass * judgePass + (1 - humanPass) * (1 - judgePass);
  if (pe === 1) return Number.NaN;
  return (po - pe) / (1 - pe);
}

/**
 * Gwet's AC1.
 *
 * Estimates chance agreement from the *mean* prevalence of the categories
 * rather than from each rater's marginals, which makes it stable where kappa
 * is not. On a heavily skewed label distribution — which a pass/fail judgement
 * on narration very likely is, since most extractions are fine — AC1 is the
 * statistic to lead with and kappa is the one to report beside it with the
 * caveat attached.
 */
export function gwetAC1(m: ConfusionMatrix): number {
  const { n } = m;
  if (n === 0) return Number.NaN;
  const po = rawAgreement(m);
  const humanPass = (m.bothPass + m.humanOnly) / n;
  const judgePass = (m.bothPass + m.judgeOnly) / n;
  const prevalence = (humanPass + judgePass) / 2;
  const pe = 2 * prevalence * (1 - prevalence);
  if (pe === 1) return Number.NaN;
  return (po - pe) / (1 - pe);
}

/** How often the human said pass. Reported always; see the module comment. */
export function baseRate(m: ConfusionMatrix): number {
  return m.n === 0 ? 0 : (m.bothPass + m.humanOnly) / m.n;
}

// ---------------------------------------------------------------------------
// Intervals
// ---------------------------------------------------------------------------

const AGREEMENT_BOOTSTRAP_ITERATIONS = 10_000;
const AGREEMENT_SEED = 0x1_d_6e_2b;

/**
 * Bootstrap interval for an agreement statistic.
 *
 * **At small n the interval on kappa is wide, and a point estimate alone is
 * close to meaningless.** With 80 free-text items a kappa of 0.7 can easily
 * carry an interval from 0.5 to 0.85, and those are very different claims
 * about whether the judge can be trusted.
 */
export function agreementInterval(
  pairs: readonly RatingPair[],
  statistic: (m: ConfusionMatrix) => number,
  alpha = 0.05,
): Interval {
  const n = pairs.length;
  const point = statistic(confusion(pairs));
  if (n < 2) {
    return {
      point,
      lower: Number.NaN,
      upper: Number.NaN,
      halfWidthPoints: Number.NaN,
      method: 'bootstrap (too few items)',
      n,
    };
  }

  const rng = new Prng(AGREEMENT_SEED);
  const replicates: number[] = [];
  for (let i = 0; i < AGREEMENT_BOOTSTRAP_ITERATIONS; i += 1) {
    const sample: RatingPair[] = [];
    for (let j = 0; j < n; j += 1) {
      const pick = pairs[rng.intBetween(0, n - 1)];
      if (pick !== undefined) sample.push(pick);
    }
    const value = statistic(confusion(sample));
    // A resample where every rating is identical makes the chance-corrected
    // statistic undefined. Dropping those rather than coercing them to 0 or 1
    // keeps the interval an interval on the statistic rather than on a
    // patched-up version of it; the count is reported.
    if (Number.isFinite(value)) replicates.push(value);
  }
  replicates.sort((a, b) => a - b);

  const lower = quantile(replicates, alpha / 2);
  const upper = quantile(replicates, 1 - alpha / 2);
  return {
    point,
    lower,
    upper,
    halfWidthPoints: ((upper - lower) / 2) * 100,
    method: `bootstrap over items, ${replicates.length}/${AGREEMENT_BOOTSTRAP_ITERATIONS} resamples defined`,
    n,
  };
}

// ---------------------------------------------------------------------------
// The full report
// ---------------------------------------------------------------------------

export interface AgreementReport {
  n: number;
  confusion: ConfusionMatrix;
  rawAgreement: number;
  /** The human's pass rate. Without it the two figures above mean little. */
  baseRate: number;
  cohensKappa: Interval;
  gwetAC1: Interval;
  /**
   * Which statistic to lead with, and why.
   *
   * Decided from the label distribution rather than by preference: kappa
   * degrades badly under heavy imbalance, so a base rate outside the middle of
   * the range makes AC1 the honest headline.
   */
  recommended: 'cohensKappa' | 'gwetAC1';
  recommendationReason: string;
  /** Agreement within each stratum, because pooled agreement hides structure. */
  byStratum: Array<{ stratum: string; n: number; rawAgreement: number; gwetAC1: number }>;
}

export const SKEW_THRESHOLD = 0.25;

export function agreementReport(pairs: readonly RatingPair[]): AgreementReport {
  const m = confusion(pairs);
  const rate = baseRate(m);
  const skewed = rate < SKEW_THRESHOLD || rate > 1 - SKEW_THRESHOLD;

  const strata = new Map<string, RatingPair[]>();
  for (const p of pairs) {
    const key = p.stratum ?? 'all';
    const group = strata.get(key) ?? [];
    group.push(p);
    strata.set(key, group);
  }

  return {
    n: m.n,
    confusion: m,
    rawAgreement: rawAgreement(m),
    baseRate: rate,
    cohensKappa: agreementInterval(pairs, cohensKappa),
    gwetAC1: agreementInterval(pairs, gwetAC1),
    recommended: skewed ? 'gwetAC1' : 'cohensKappa',
    recommendationReason: skewed
      ? `the human passed ${(rate * 100).toFixed(0)}% of items, which is skewed enough that kappa understates agreement; AC1 is the honest headline and kappa is reported beside it`
      : `the label distribution is near balanced (${(rate * 100).toFixed(0)}% pass), where kappa is well behaved`,
    byStratum: [...strata.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([stratum, group]) => {
        const sub = confusion(group);
        return {
          stratum,
          n: sub.n,
          rawAgreement: rawAgreement(sub),
          gwetAC1: gwetAC1(sub),
        };
      }),
  };
}

/**
 * The intra-rater ceiling.
 *
 * With a single annotator there is otherwise no way to tell "the judge is
 * wrong" from "the task is ambiguous". Re-labelling a subset after a gap and
 * measuring the annotator against themselves gives the ceiling: **the judge
 * cannot meaningfully be expected to agree with the human more than the human
 * agrees with themselves.**
 *
 * A judge at 0.72 against a ceiling of 0.75 is doing about as well as the task
 * allows. The same 0.72 against a ceiling of 0.95 is a judge with a real
 * problem. Without the ceiling those two situations are indistinguishable, and
 * the number alone invites the wrong one to be assumed.
 */
export interface IntraRaterReport {
  n: number;
  rawAgreement: number;
  gwetAC1: Interval;
  /** Days between the two labelling passes, so a short gap is visible. */
  gapDays: number | null;
}

export function intraRaterReport(
  firstPass: readonly RatingPair[],
  gapDays: number | null,
): IntraRaterReport {
  const m = confusion(firstPass);
  return {
    n: m.n,
    rawAgreement: rawAgreement(m),
    gwetAC1: agreementInterval(firstPass, gwetAC1),
    gapDays,
  };
}
