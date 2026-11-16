import type { StepName } from './normalise.ts';
import {
  LOCALE_DATE_CHAIN,
  LOCALE_IDENTIFIER_CHAIN,
  LOCALE_NUMERIC_CHAIN,
  LOCALE_TEXT_CHAIN,
  NAIVE_DATE_CHAIN,
  NAIVE_IDENTIFIER_CHAIN,
  NAIVE_NUMERIC_CHAIN,
  NAIVE_TEXT_CHAIN,
} from './normalise.ts';

/**
 * The field specification registry — the real shared contract of this project.
 *
 * Accuracy is defined by this file, not by the Zod schema. A schema encodes
 * neither generation weights nor comparison semantics: it cannot say that an
 * amount is worth three times a sender account, that a fee array aligns by
 * label rather than by index, that a correctly-predicted null is a success, or
 * that a wrong IBAN and a wrong name are wrong in different ways. Every one of
 * those decisions changes the headline number, so every one of them is written
 * down here and hashed into each eval run.
 *
 * The generator, the extractor, the scorer and the dashboard all read this
 * registry. There is no second place where a field's semantics are decided.
 */

export const FIELD_KEYS = [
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
  'fees',
  'totalFees',
  'totalDebited',
] as const;

export type FieldKey = (typeof FIELD_KEYS)[number];

/**
 * How a predicted value is compared with ground truth.
 *
 * - `exact` — string equality after the version's normalisation chain.
 * - `money` — both sides parsed to integer minor units; equality is on the
 *   integers. Zero tolerance, because there is no rounding left to disagree
 *   about once the value is an integer count of halalas.
 * - `date` — both sides resolved to an ISO Gregorian date; equality on that.
 * - `iban` — equality on the compacted upper-case form. The mod-97 result is
 *   recorded alongside but does not decide correctness: an IBAN that passes
 *   the checksum and is still the wrong account is wrong.
 * - `currencyCode` — printed text mapped through a bilingual lexicon to an ISO
 *   4217 code; equality on the code.
 * - `textSimilarity` — normalised edit-distance ratio at or above `tolerance`.
 *   Used only for human names, which wrap across lines and legitimately vary
 *   in internal whitespace.
 * - `narrationBimodal` — exact match in `purpose_code` mode, judge-scored in
 *   `free_text` mode. The mode is a property of the document, declared by the
 *   generator, never inferred from the model's answer.
 * - `feeArraySetByLabel` — see `arrayAlignmentKey` below.
 */
export type ComparatorName =
  | 'exact'
  | 'money'
  | 'date'
  | 'iban'
  | 'currencyCode'
  | 'textSimilarity'
  | 'narrationBimodal'
  | 'feeArraySetByLabel';

/**
 * Which family of normalisation chain a field belongs to. The *family* is a
 * property of the field and is fixed; which *chain* implements that family is
 * chosen by the extractor version, so v0 and v2 can differ without the scorer
 * changing.
 */
export type NormalisationFamily = 'text' | 'numeric' | 'identifier' | 'date';

export interface FieldSpec {
  key: FieldKey;
  comparator: ComparatorName;
  normalisationFamily: NormalisationFamily;
  /**
   * For `textSimilarity`, the minimum ratio counted as a match. For every
   * other comparator this is 0 and exact equality is required — money in
   * particular has no tolerance at all.
   */
  tolerance: number;
  /** True when the generator always renders this field on every document. */
  required: boolean;
  /**
   * Whether a non-null prediction can be a *fabrication*.
   *
   * For a scalar field printed on every document, a non-null wrong answer is a
   * wrong value, not a fabrication — counting it as a hallucination would
   * inflate the hallucination column with ordinary misreads. So for scalars
   * this is true exactly when `required` is false.
   *
   * **Array fields are the exception, and `fees` is one.** The array itself is
   * always printed, but its *membership* can be invented: a model that returns
   * a `swift_fee` line on a document that has none has fabricated a fee,
   * regardless of the array being present. Eligibility therefore attaches to
   * the array's elements, not to the array. Any field that is both `required`
   * and hallucination-eligible must declare an `arrayAlignmentKey`, and a test
   * enforces that.
   */
  hallucinationEligible: boolean;
  /**
   * Contribution to the weighted per-document score. Chosen deliberately: the
   * fields a wrong answer would actually cost money on carry the most weight.
   */
  weight: number;
  /** Minimum IoU for the localisation metric to count this box as correct. */
  bboxIouThreshold: number;
  /**
   * Whether a correctly-predicted null counts as correct.
   *
   * True everywhere in this registry. The alternative — excluding
   * absent-and-correctly-absent fields from the denominator — would reward a
   * model for returning null on everything, because it would shrink the
   * denominator instead of earning a point.
   */
  nullCountsAsCorrect: boolean;
  /**
   * Alignment key for array-valued fields.
   *
   * `fees` aligns by **label**, never by index. A response that lists the same
   * fee lines in a different order from the document is correct, and
   * index-wise comparison would score it zero — producing a large, entirely
   * artificial accuracy difference between templates that happen to print
   * fees in different orders.
   */
  arrayAlignmentKey?: 'label';
}

const spec = (s: FieldSpec): FieldSpec => s;

export const FIELD_SPEC: Readonly<Record<FieldKey, FieldSpec>> = {
  reference: spec({
    key: 'reference',
    comparator: 'exact',
    normalisationFamily: 'identifier',
    tolerance: 0,
    required: true,
    hallucinationEligible: false,
    weight: 2,
    bboxIouThreshold: 0.5,
    nullCountsAsCorrect: true,
  }),
  valueDate: spec({
    key: 'valueDate',
    comparator: 'date',
    // Not 'numeric': the numeric chain strips ASCII spaces as grouping
    // separators, which turns "25 رمضان 1447" into something no parser reads.
    normalisationFamily: 'date',
    tolerance: 0,
    required: true,
    hallucinationEligible: false,
    weight: 2,
    bboxIouThreshold: 0.5,
    nullCountsAsCorrect: true,
  }),
  currency: spec({
    key: 'currency',
    comparator: 'currencyCode',
    normalisationFamily: 'identifier',
    tolerance: 0,
    required: true,
    hallucinationEligible: false,
    weight: 2,
    // A three-letter code occupies a small box, and a small box makes IoU
    // unforgiving for reasons unrelated to whether the model found the field.
    bboxIouThreshold: 0.3,
    nullCountsAsCorrect: true,
  }),
  senderName: spec({
    key: 'senderName',
    comparator: 'textSimilarity',
    normalisationFamily: 'text',
    tolerance: 0.95,
    required: true,
    hallucinationEligible: false,
    weight: 1,
    bboxIouThreshold: 0.5,
    nullCountsAsCorrect: true,
  }),
  senderAccount: spec({
    key: 'senderAccount',
    comparator: 'exact',
    normalisationFamily: 'identifier',
    tolerance: 0,
    required: false,
    hallucinationEligible: true,
    weight: 1,
    bboxIouThreshold: 0.5,
    nullCountsAsCorrect: true,
  }),
  beneficiaryName: spec({
    key: 'beneficiaryName',
    comparator: 'textSimilarity',
    normalisationFamily: 'text',
    tolerance: 0.95,
    required: true,
    hallucinationEligible: false,
    weight: 2,
    bboxIouThreshold: 0.5,
    nullCountsAsCorrect: true,
  }),
  beneficiaryAccount: spec({
    key: 'beneficiaryAccount',
    comparator: 'exact',
    normalisationFamily: 'identifier',
    tolerance: 0,
    required: false,
    hallucinationEligible: true,
    weight: 1,
    bboxIouThreshold: 0.5,
    nullCountsAsCorrect: true,
  }),
  beneficiaryIban: spec({
    key: 'beneficiaryIban',
    comparator: 'iban',
    normalisationFamily: 'identifier',
    tolerance: 0,
    required: true,
    hallucinationEligible: false,
    weight: 3,
    bboxIouThreshold: 0.5,
    nullCountsAsCorrect: true,
  }),
  narration: spec({
    key: 'narration',
    comparator: 'narrationBimodal',
    normalisationFamily: 'text',
    tolerance: 0,
    required: false,
    hallucinationEligible: true,
    weight: 1,
    // A multi-line prose block: a box that covers the right paragraph but
    // clips a trailing line is a hit, not a miss.
    bboxIouThreshold: 0.4,
    nullCountsAsCorrect: true,
  }),
  amount: spec({
    key: 'amount',
    comparator: 'money',
    normalisationFamily: 'numeric',
    tolerance: 0,
    required: true,
    hallucinationEligible: false,
    weight: 3,
    bboxIouThreshold: 0.5,
    nullCountsAsCorrect: true,
  }),
  fees: spec({
    key: 'fees',
    comparator: 'feeArraySetByLabel',
    normalisationFamily: 'numeric',
    tolerance: 0,
    required: true,
    hallucinationEligible: true,
    weight: 2,
    bboxIouThreshold: 0.5,
    nullCountsAsCorrect: true,
    arrayAlignmentKey: 'label',
  }),
  totalFees: spec({
    key: 'totalFees',
    comparator: 'money',
    normalisationFamily: 'numeric',
    tolerance: 0,
    required: false,
    hallucinationEligible: true,
    weight: 1,
    bboxIouThreshold: 0.5,
    nullCountsAsCorrect: true,
  }),
  totalDebited: spec({
    key: 'totalDebited',
    comparator: 'money',
    normalisationFamily: 'numeric',
    tolerance: 0,
    required: true,
    hallucinationEligible: false,
    weight: 2,
    bboxIouThreshold: 0.5,
    nullCountsAsCorrect: true,
  }),
};

export const FIELD_SPECS: readonly FieldSpec[] = FIELD_KEYS.map((k) => FIELD_SPEC[k]);

export const TOTAL_FIELD_WEIGHT = FIELD_SPECS.reduce((sum, s) => sum + s.weight, 0);

/** Fields a fabricated value can be counted against. */
export const HALLUCINATION_ELIGIBLE_FIELDS: readonly FieldKey[] = FIELD_SPECS.filter(
  (s) => s.hallucinationEligible,
).map((s) => s.key);

// ---------------------------------------------------------------------------
// Normalisation chain selection
// ---------------------------------------------------------------------------

/**
 * A normaliser is the per-version choice of which chain implements each
 * family. This is the only thing the locale intervention changes, which is
 * what makes v2 a single attributable intervention rather than a bundle.
 */
export interface Normaliser {
  id: string;
  chains: Readonly<Record<NormalisationFamily, readonly StepName[]>>;
  /**
   * How a printed date is resolved to a canonical ISO Gregorian date.
   *
   * Parsing is normalisation, so it belongs to the version, not to the
   * comparator. The first version of this code put the character chain under
   * the version but left date parsing in the scorer, which meant the naive
   * version read Hijri and Arabic-month dates perfectly — and v2's date work
   * would have measured as zero improvement for no reason other than a
   * misplaced responsibility.
   *
   * `iso-only` is what a twenty-minute implementation does: accept
   * `YYYY-MM-DD`, give up on everything else.
   */
  dateParser: 'iso-only' | 'locale';
  /**
   * How printed currency text is resolved to an ISO 4217 code.
   *
   * `code-only` accepts a three-letter code and nothing else. `lexicon` maps
   * written names in both languages. Same reasoning as above: a naive
   * implementation does not ship a bilingual currency lexicon.
   */
  currencyResolution: 'code-only' | 'lexicon';
}

/** v0 and v1: what a twenty-minute implementation does. */
export const NAIVE_NORMALISER: Normaliser = {
  id: 'naive',
  chains: {
    text: NAIVE_TEXT_CHAIN,
    numeric: NAIVE_NUMERIC_CHAIN,
    identifier: NAIVE_IDENTIFIER_CHAIN,
    date: NAIVE_DATE_CHAIN,
  },
  dateParser: 'iso-only',
  currencyResolution: 'code-only',
};

/** v2 onward. */
export const LOCALE_NORMALISER: Normaliser = {
  id: 'locale',
  chains: {
    text: LOCALE_TEXT_CHAIN,
    numeric: LOCALE_NUMERIC_CHAIN,
    identifier: LOCALE_IDENTIFIER_CHAIN,
    date: LOCALE_DATE_CHAIN,
  },
  dateParser: 'locale',
  currencyResolution: 'lexicon',
};

export function chainFor(normaliser: Normaliser, spec_: FieldSpec): readonly StepName[] {
  return normaliser.chains[spec_.normalisationFamily];
}
