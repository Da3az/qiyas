import {
  applyChain,
  canonicalCurrency,
  canonicalFeeLabel,
  chainFor,
  checkIban,
  FIELD_SPEC,
  isCurrency,
  isValidIsoDate,
  parseDateLocale,
  parseDateNaive,
  similarity,
  tryParseMinor,
  type Currency,
  type ExtractionOutput,
  type FeeLabel,
  type FieldKey,
  type FieldSpec,
  type GroundTruthReceipt,
  type Normaliser,
} from '@qiyas/schema';

/**
 * Per-field comparison.
 *
 * The scorer is identical for every row of the results table. Normalisation
 * happens in the *extractor version*, never here: if the scorer normalised,
 * v0's output would be silently repaired before being compared and the locale
 * work in v2 would have nothing measurable to do.
 *
 * The comparison therefore takes a `Normaliser` as an argument — it is a
 * property of the version under test, recorded in the run, not a property of
 * the scorer.
 */

/**
 * Four error classes, not two.
 *
 * - `wrong` — ground truth present, prediction present, no match, and the
 *   prediction is not of a form that would survive review.
 * - `plausible_substitution` — the same, except the prediction *reads clean*:
 *   a number of the right shape, a date that is a real date, an IBAN whose
 *   checksum passes. This is the characteristic failure of an
 *   instruction-tuned model reading an unclear figure — it drifts to the more
 *   probable form, so the output looks correct and the error is invisible
 *   without the source page. For numeric fields a plausible wrong number
 *   passes human review, which is the strongest argument for the checksum and
 *   arithmetic checks.
 * - `fabricated` — the field is absent from the source and the model returned
 *   a value. Only possible on fields the generator sometimes omits; on a field
 *   printed on every document a wrong answer is a misread, and counting it as
 *   a fabrication would fill the hallucination column with ordinary errors.
 * - `omitted` — ground truth present, model returned null. Likely the largest
 *   class on degraded images.
 */
export type FieldVerdict =
  'correct' | 'wrong' | 'plausible_substitution' | 'fabricated' | 'omitted';

export interface FieldOutcome {
  key: FieldKey;
  verdict: FieldVerdict;
  /** Contribution in [0, 1]. Binary for scalars; a set score for `fees`. */
  score: number;
  weight: number;
  expected: string | null;
  predicted: string | null;
  /**
   * The prediction reached the comparator but could not be interpreted at all
   * — an amount that is not a number after the version's normalisation, a date
   * that resolves to nothing. Recorded separately from the verdict because it
   * diagnoses the *normalisation chain*, not the model: an Arabic-Indic amount
   * is unparseable under the naive chain and parses cleanly under the locale
   * one, and that difference is the whole of v2.
   */
  unparseable: boolean;
}

/** Everything a comparison needs that is not the value itself. */
interface Ctx {
  spec: FieldSpec;
  normaliser: Normaliser;
  currency: Currency;
}

/** Three-letter ISO code or nothing. The naive currency resolution. */
function codeOnlyCurrency(value: string): Currency | null {
  const upper = value.trim().toUpperCase();
  return upper.length === 3 && isCurrency(upper) ? upper : null;
}

function normalise(value: string, ctx: Ctx): string {
  return applyChain(value, chainFor(ctx.normaliser, ctx.spec));
}

/**
 * Is a wrong numeric answer of the shape that survives review?
 *
 * Same digit count with a single substituted digit, or a transposition of two
 * adjacent digits. Both produce a number that looks entirely ordinary, which
 * is the point: they are invisible without the source page.
 */
function isPlausibleDigitError(expected: string, predicted: string): boolean {
  if (expected === predicted) return false;
  if (expected.length !== predicted.length) return false;

  let differences = 0;
  let firstDifference = -1;
  for (let i = 0; i < expected.length; i += 1) {
    if (expected[i] !== predicted[i]) {
      differences += 1;
      if (firstDifference === -1) firstDifference = i;
    }
  }
  if (differences === 1) return true;
  if (differences === 2 && firstDifference >= 0) {
    const i = firstDifference;
    return expected[i] === predicted[i + 1] && expected[i + 1] === predicted[i];
  }
  return false;
}

interface ScalarComparison {
  match: boolean;
  plausible: boolean;
  unparseable: boolean;
}

function compareScalar(expected: string, predicted: string, ctx: Ctx): ScalarComparison {
  const normalised = normalise(predicted, ctx);

  switch (ctx.spec.comparator) {
    case 'money': {
      const got = tryParseMinor(normalised, ctx.currency);
      const want = tryParseMinor(expected, ctx.currency);
      if (got === null) return { match: false, plausible: false, unparseable: true };
      if (want === null) throw new Error(`ground truth money is unparseable: ${expected}`);
      return {
        match: got === want,
        plausible: got !== want && isPlausibleDigitError(String(want), String(got)),
        unparseable: false,
      };
    }

    case 'date': {
      // Which parser runs is a property of the *version*, not the scorer.
      // v0 and v1 accept ISO and nothing else, which is what a twenty-minute
      // implementation does; v2's date work is the difference between the two
      // and is only measurable because the choice lives here.
      const got =
        ctx.normaliser.dateParser === 'locale'
          ? parseDateLocale(normalised)
          : parseDateNaive(normalised);
      if (got === null) return { match: false, plausible: false, unparseable: true };
      // A wrong date that is nonetheless a real date reads clean.
      return {
        match: got === expected,
        plausible: got !== expected && isValidIsoDate(got),
        unparseable: false,
      };
    }

    case 'iban': {
      const check = checkIban(normalised);
      if (normalised === expected) return { match: true, plausible: false, unparseable: false };
      return {
        match: false,
        // A wrong IBAN whose mod-97 passes is the worst case: it survives
        // every check short of comparing it with the source.
        plausible: check.valid,
        unparseable: check.reason === 'bad-charset' || check.reason === 'empty',
      };
    }

    case 'currencyCode': {
      // Likewise: a naive implementation does not ship a bilingual currency
      // lexicon, so it accepts a three-letter code and nothing else.
      const got =
        ctx.normaliser.currencyResolution === 'lexicon'
          ? canonicalCurrency(normalised)
          : codeOnlyCurrency(normalised);
      if (got === null) return { match: false, plausible: false, unparseable: true };
      return { match: got === expected, plausible: got !== expected, unparseable: false };
    }

    case 'textSimilarity': {
      const want = normalise(expected, ctx);
      const ratio = similarity(want, normalised);
      return {
        match: ratio >= ctx.spec.tolerance,
        // Close but under threshold: a name that reads as the right person.
        plausible: ratio < ctx.spec.tolerance && ratio >= 0.8,
        unparseable: normalised.length === 0,
      };
    }

    case 'exact':
    case 'narrationBimodal': {
      const want = normalise(expected, ctx);
      return {
        match: want === normalised,
        plausible: want !== normalised && isPlausibleDigitError(want, normalised),
        unparseable: normalised.length === 0,
      };
    }

    case 'feeArraySetByLabel':
      throw new Error('fees are compared as a set, not as a scalar');
  }
}

function verdictFor(
  expected: string | null,
  predicted: string | null,
  comparison: ScalarComparison | null,
  spec: FieldSpec,
): FieldVerdict {
  if (expected === null) {
    if (predicted === null) return 'correct';
    // A value where the source has none. Only counted as a fabrication on a
    // field that can legitimately be absent.
    return spec.hallucinationEligible ? 'fabricated' : 'wrong';
  }
  if (predicted === null) return 'omitted';
  if (comparison === null) return 'wrong';
  if (comparison.match) return 'correct';
  return comparison.plausible ? 'plausible_substitution' : 'wrong';
}

export function compareScalarField(
  key: Exclude<FieldKey, 'fees'>,
  expected: string | null,
  predicted: string | null,
  normaliser: Normaliser,
  currency: Currency,
): FieldOutcome {
  const spec = FIELD_SPEC[key];
  const ctx: Ctx = { spec, normaliser, currency };
  const comparison =
    expected === null || predicted === null ? null : compareScalar(expected, predicted, ctx);
  const verdict = verdictFor(expected, predicted, comparison, spec);

  return {
    key,
    verdict,
    score: verdict === 'correct' ? 1 : 0,
    weight: spec.weight,
    expected,
    predicted,
    unparseable: comparison?.unparseable ?? false,
  };
}

// ---------------------------------------------------------------------------
// Fees
// ---------------------------------------------------------------------------

export interface FeeLineOutcome {
  /** Canonical label, or the printed label when it mapped to nothing. */
  label: string;
  verdict: FieldVerdict;
  expectedMinor: number | null;
  predicted: string | null;
}

export interface FeeComparison {
  outcome: FieldOutcome;
  lines: FeeLineOutcome[];
}

/**
 * Compare the fee array **by label, never by index**.
 *
 * A response listing the same fee lines in a different order from the
 * document is correct. Index-wise comparison would score it zero, producing a
 * large and entirely artificial accuracy difference between templates that
 * happen to print fees in different orders.
 *
 * The score is the fraction of the *union* of expected and predicted labels
 * that match on both label and amount, which penalises an omitted line and a
 * fabricated one equally — an invented SWIFT fee is as wrong as a missed one.
 *
 * A printed label that maps to nothing in the lexicon is counted as a line the
 * model produced that ground truth does not have. That is the right
 * accounting: a fee line nobody can identify is not evidence the amount was
 * read correctly.
 */
export function compareFees(
  expected: GroundTruthReceipt['fees'],
  predicted: ExtractionOutput['fees'],
  normaliser: Normaliser,
  currency: Currency,
): FeeComparison {
  const spec = FIELD_SPEC.fees;
  const ctx: Ctx = { spec, normaliser, currency };

  const expectedByLabel = new Map<string, number>(
    expected.map((line) => [line.label as string, line.amountMinor]),
  );

  const predictedByLabel = new Map<string, string>();
  let unidentified = 0;
  for (const line of predicted) {
    const canonical: string =
      canonicalFeeLabel(line.label) ?? `unidentified:${(unidentified += 1)}`;
    // A duplicate label keeps the first occurrence; a second line for the same
    // fee is itself a fabrication and is counted below through the union.
    if (!predictedByLabel.has(canonical)) predictedByLabel.set(canonical, line.amount);
  }

  const labels = new Set<string>([...expectedByLabel.keys(), ...predictedByLabel.keys()]);
  const lines: FeeLineOutcome[] = [];
  let matched = 0;

  for (const label of labels) {
    const expectedMinor = expectedByLabel.get(label) ?? null;
    const predictedText = predictedByLabel.get(label) ?? null;

    if (expectedMinor === null) {
      lines.push({ label, verdict: 'fabricated', expectedMinor: null, predicted: predictedText });
      continue;
    }
    if (predictedText === null) {
      lines.push({ label, verdict: 'omitted', expectedMinor, predicted: null });
      continue;
    }
    const got = tryParseMinor(normalise(predictedText, ctx), currency);
    if (got === expectedMinor) {
      matched += 1;
      lines.push({ label, verdict: 'correct', expectedMinor, predicted: predictedText });
    } else {
      const plausible = got !== null && isPlausibleDigitError(String(expectedMinor), String(got));
      lines.push({
        label,
        verdict: plausible ? 'plausible_substitution' : 'wrong',
        expectedMinor,
        predicted: predictedText,
      });
    }
  }

  const score = labels.size === 0 ? 1 : matched / labels.size;
  const verdict: FieldVerdict =
    score === 1 ? 'correct' : (lines.find((l) => l.verdict !== 'correct')?.verdict ?? 'wrong');

  return {
    outcome: {
      key: 'fees',
      verdict,
      score,
      weight: spec.weight,
      expected: expected.map((l) => `${l.label}=${l.amountMinor}`).join(','),
      predicted: predicted.map((l) => `${l.label}=${l.amount}`).join(','),
      unparseable: false,
    },
    lines,
  };
}

export function canonicalFeeLabels(fees: GroundTruthReceipt['fees']): FeeLabel[] {
  return fees.map((f) => f.label);
}
