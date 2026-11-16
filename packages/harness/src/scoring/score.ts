import {
  FIELD_KEYS,
  FIELD_SPEC,
  formatMinor,
  TOTAL_FIELD_WEIGHT,
  type BoundingBox,
  type BoxableField,
  type ExtractionOutput,
  type FieldKey,
  type GroundTruthReceipt,
  type Normaliser,
} from '@qiyas/schema';
import {
  compareFees,
  compareScalarField,
  type FeeLineOutcome,
  type FieldOutcome,
} from './compare.ts';
import { scoreLocalisation, type LocalisationResult } from './localisation.ts';

/**
 * How accuracy is defined, in one place.
 *
 * The headline number is a **weighted mean over fields within a document,
 * averaged over documents**:
 *
 *     score(doc) = sum_f w_f * s_f / sum_f w_f
 *     accuracy   = mean over documents of score(doc)
 *
 * Three choices in that formula each move the number, so each is stated rather
 * than inherited:
 *
 * 1. **The document is the unit, not the field.** Averaging over documents
 *    matches the independent unit used for the confidence interval. A micro
 *    average over every field comparison in the run would weight documents by
 *    how many optional fields they happen to print, and would make the
 *    interval calculation inconsistent with the point estimate.
 *
 * 2. **Fields are weighted.** An unweighted micro average is the least
 *    defensible default: it says a sender account number matters exactly as
 *    much as the transfer amount. The weights are declared in `FIELD_SPEC`
 *    and hashed into the run.
 *
 * 3. **A correctly-predicted null counts as correct**, and stays in the
 *    denominator. Dropping absent-and-correctly-absent fields would reward a
 *    model for answering null to everything, because it shrinks the
 *    denominator instead of earning a point.
 *
 * The unweighted variants are computed too and reported in `docs/evals.md`, so
 * a reader can see how much of the headline figure is the weighting.
 */

export interface DocumentScore {
  documentId: string;
  /** The headline per-document figure: weighted, in [0, 1]. */
  weighted: number;
  /** The same thing with every field weighted 1, for comparison. */
  unweighted: number;
  outcomes: FieldOutcome[];
  feeLines: FeeLineOutcome[];
  localisation: LocalisationResult;
  /** Counts by verdict, for the error-class columns. */
  verdictCounts: Record<FieldOutcome['verdict'], number>;
  /** Fields whose prediction could not be interpreted at all. */
  unparseableFields: FieldKey[];
}

/**
 * The canonical expected string for a scalar field.
 *
 * Money is rendered to a plain decimal rather than compared as an integer,
 * because the comparator parses both sides through the same code path — which
 * means a bug in `parseMinor` fails loudly on ground truth rather than
 * silently scoring every prediction wrong.
 */
export function expectedScalar(
  truth: GroundTruthReceipt | Omit<GroundTruthReceipt, 'boxes'>,
  key: Exclude<FieldKey, 'fees'>,
): string | null {
  switch (key) {
    case 'reference':
      return truth.reference;
    case 'valueDate':
      return truth.valueDateIso;
    case 'currency':
      return truth.currency;
    case 'senderName':
      return truth.senderName;
    case 'senderAccount':
      return truth.senderAccount;
    case 'beneficiaryName':
      return truth.beneficiaryName;
    case 'beneficiaryAccount':
      return truth.beneficiaryAccount;
    case 'beneficiaryIban':
      return truth.beneficiaryIban;
    case 'narration':
      return truth.narration;
    case 'amount':
      return formatMinor(truth.amountMinor, truth.currency);
    case 'totalFees':
      return truth.totalFeesMinor === null
        ? null
        : formatMinor(truth.totalFeesMinor, truth.currency);
    case 'totalDebited':
      return formatMinor(truth.totalDebitedMinor, truth.currency);
  }
}

function predictedScalar(
  prediction: ExtractionOutput,
  key: Exclude<FieldKey, 'fees'>,
): string | null {
  return prediction[key];
}

const SCALAR_KEYS = FIELD_KEYS.filter((k): k is Exclude<FieldKey, 'fees'> => k !== 'fees');

export interface ScoreOptions {
  documentId: string;
  truth: Omit<GroundTruthReceipt, 'boxes'>;
  expectedBoxes: Partial<Record<BoxableField, BoundingBox>>;
  prediction: ExtractionOutput;
  normaliser: Normaliser;
}

export function scoreDocument(options: ScoreOptions): DocumentScore {
  const { truth, prediction, normaliser } = options;
  const outcomes: FieldOutcome[] = [];

  for (const key of SCALAR_KEYS) {
    outcomes.push(
      compareScalarField(
        key,
        expectedScalar(truth, key),
        predictedScalar(prediction, key),
        normaliser,
        truth.currency,
      ),
    );
  }

  const fees = compareFees(truth.fees, prediction.fees, normaliser, truth.currency);
  outcomes.push(fees.outcome);

  const weightedTotal = outcomes.reduce((sum, o) => sum + o.weight * o.score, 0);
  const unweightedTotal = outcomes.reduce((sum, o) => sum + o.score, 0);

  const verdictCounts: Record<FieldOutcome['verdict'], number> = {
    correct: 0,
    wrong: 0,
    plausible_substitution: 0,
    fabricated: 0,
    omitted: 0,
  };
  for (const outcome of outcomes) verdictCounts[outcome.verdict] += 1;
  // Fee *lines* are counted individually too, because a document with one
  // fabricated fee line among four is not the same as one with four.
  for (const line of fees.lines) {
    if (line.verdict !== 'correct') verdictCounts[line.verdict] += 1;
  }

  return {
    documentId: options.documentId,
    weighted: weightedTotal / TOTAL_FIELD_WEIGHT,
    unweighted: unweightedTotal / outcomes.length,
    outcomes,
    feeLines: fees.lines,
    localisation: scoreLocalisation(options.expectedBoxes, prediction.boxes),
    verdictCounts,
    unparseableFields: outcomes.filter((o) => o.unparseable).map((o) => o.key),
  };
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

export interface AggregateMetrics {
  n: number;
  /** The headline accuracy: mean of the per-document weighted scores. */
  fieldAccuracy: number;
  /** The same without field weights, reported for comparison. */
  unweightedFieldAccuracy: number;
  /**
   * Micro accuracy: correct comparisons over all comparisons in the run,
   * ignoring document boundaries. Reported because it is the number most
   * people expect, and because the gap between it and the headline is itself
   * informative about how uneven the corpus is.
   */
  microFieldAccuracy: number;
  /** Fabrications over the comparisons where a fabrication was possible. */
  hallucinationRate: number;
  /** Omissions over the comparisons where ground truth was present. */
  omissionRate: number;
  /** Wrong-but-clean-looking answers, over the same denominator as omissions. */
  plausibleSubstitutionRate: number;
  localisationAccuracy: number;
  meanIou: number;
  meanTransposedIou: number;
}

export function aggregate(scores: readonly DocumentScore[]): AggregateMetrics {
  const n = scores.length;
  if (n === 0) {
    return {
      n: 0,
      fieldAccuracy: 0,
      unweightedFieldAccuracy: 0,
      microFieldAccuracy: 0,
      hallucinationRate: 0,
      omissionRate: 0,
      plausibleSubstitutionRate: 0,
      localisationAccuracy: 0,
      meanIou: 0,
      meanTransposedIou: 0,
    };
  }

  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

  let microCorrect = 0;
  let microTotal = 0;
  let fabricationOpportunities = 0;
  let fabrications = 0;
  let presentGroundTruth = 0;
  let omissions = 0;
  let plausible = 0;

  for (const score of scores) {
    for (const outcome of score.outcomes) {
      microTotal += 1;
      microCorrect += outcome.score;
      const spec = FIELD_SPEC[outcome.key];
      if (outcome.expected === null) {
        if (spec.hallucinationEligible) fabricationOpportunities += 1;
        if (outcome.verdict === 'fabricated') fabrications += 1;
      } else {
        presentGroundTruth += 1;
        if (outcome.verdict === 'omitted') omissions += 1;
        if (outcome.verdict === 'plausible_substitution') plausible += 1;
      }
    }
    // Fee lines contribute to the fabrication and omission denominators too:
    // the array is always printed, but its membership can be invented.
    for (const line of score.feeLines) {
      if (line.expectedMinor === null) {
        fabricationOpportunities += 1;
        if (line.verdict === 'fabricated') fabrications += 1;
      } else {
        presentGroundTruth += 1;
        if (line.verdict === 'omitted') omissions += 1;
        if (line.verdict === 'plausible_substitution') plausible += 1;
      }
    }
  }

  return {
    n,
    fieldAccuracy: mean(scores.map((s) => s.weighted)),
    unweightedFieldAccuracy: mean(scores.map((s) => s.unweighted)),
    microFieldAccuracy: microTotal === 0 ? 0 : microCorrect / microTotal,
    hallucinationRate: fabricationOpportunities === 0 ? 0 : fabrications / fabricationOpportunities,
    omissionRate: presentGroundTruth === 0 ? 0 : omissions / presentGroundTruth,
    plausibleSubstitutionRate: presentGroundTruth === 0 ? 0 : plausible / presentGroundTruth,
    localisationAccuracy: mean(scores.map((s) => s.localisation.accuracy)),
    meanIou: mean(scores.map((s) => s.localisation.meanIou)),
    meanTransposedIou: mean(scores.map((s) => s.localisation.meanTransposedIou)),
  };
}

/** Per-field accuracy, for the slice tables and the dashboard. */
export function perFieldAccuracy(
  scores: readonly DocumentScore[],
): Record<FieldKey, { accuracy: number; n: number }> {
  const totals = new Map<FieldKey, { sum: number; n: number }>();
  for (const score of scores) {
    for (const outcome of score.outcomes) {
      const entry = totals.get(outcome.key) ?? { sum: 0, n: 0 };
      entry.sum += outcome.score;
      entry.n += 1;
      totals.set(outcome.key, entry);
    }
  }
  const out = {} as Record<FieldKey, { accuracy: number; n: number }>;
  for (const key of FIELD_KEYS) {
    const entry = totals.get(key) ?? { sum: 0, n: 0 };
    out[key] = { accuracy: entry.n === 0 ? 0 : entry.sum / entry.n, n: entry.n };
  }
  return out;
}
