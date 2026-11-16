import * as z from 'zod';
import { CURRENCIES, type Currency } from './currency.ts';
import type { Minor } from './money.ts';

/**
 * The frozen contract for a bank transfer receipt.
 *
 * Two schemas live here and they are deliberately different shapes:
 *
 * - `GroundTruthReceipt` is what the generator knows. Typed, exact, canonical:
 *   money is integer minor units, dates are ISO Gregorian, the IBAN is
 *   compact and upper-case.
 *
 * - `ExtractionOutput` is what a model returns. **Every scalar is a string**,
 *   carrying the characters as printed on the page.
 *
 * That second choice is the load-bearing one. If the extraction schema asked
 * for `amount: number`, the model would have to perform the digit conversion,
 * separator interpretation and minor-unit scaling itself, inside its own
 * decoding — and the Arabic locale work in v2 would have no surface to act on,
 * because there would be nothing left to normalise. Asking for the printed
 * string puts the conversion in our code, where it can be versioned, measured
 * and attributed to a single row of the results table.
 */

// ---------------------------------------------------------------------------
// Fee lines
// ---------------------------------------------------------------------------

/**
 * The closed set of fee lines a receipt can carry.
 *
 * `vat` appears only on domestic (SAR) documents. The others are drawn from a
 * small discrete set of realistic values, which has a consequence the harness
 * must account for: a predictor that ignores the document entirely and emits
 * the modal fee scores well on these fields. That is exactly what the
 * majority-class baseline row quantifies.
 */
export const FEE_LABELS = ['transfer_fee', 'vat', 'swift_fee', 'correspondent_fee'] as const;
export type FeeLabel = (typeof FEE_LABELS)[number];

export interface GroundTruthFeeLine {
  label: FeeLabel;
  amountMinor: Minor;
}

// ---------------------------------------------------------------------------
// Bounding boxes
// ---------------------------------------------------------------------------

/**
 * `[ymin, xmin, ymax, xmax]`, each normalised to the integer range 0–1000.
 *
 * The 0–1000 range is documented by the provider ("The coordinates, relative
 * to image dimensions, scale to [0, 1000]"). **The axis order is not.** It is
 * the order the provider's own cookbook examples use, under the key `box_2d`,
 * but no documentation page states it.
 *
 * Because the order is undocumented, two things follow and both are
 * implemented rather than assumed: the prompt states the convention
 * explicitly instead of relying on a default, and the scorer runs an
 * orientation check that recomputes localisation IoU under the transposed
 * convention. If the transposed score is systematically better, the assumption
 * here is wrong and the run is flagged rather than silently published.
 */
export type BoundingBox = readonly [ymin: number, xmin: number, ymax: number, xmax: number];

export const BOX_COORD_MAX = 1000;

const boxSchema = z
  .tuple([
    z.int().min(0).max(BOX_COORD_MAX),
    z.int().min(0).max(BOX_COORD_MAX),
    z.int().min(0).max(BOX_COORD_MAX),
    z.int().min(0).max(BOX_COORD_MAX),
  ])
  .describe('[ymin, xmin, ymax, xmax], each 0-1000 relative to the page image');

/** Fields a bounding box is requested and scored for. */
export const BOXABLE_FIELDS = [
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
] as const;
export type BoxableField = (typeof BOXABLE_FIELDS)[number];

// ---------------------------------------------------------------------------
// Ground truth
// ---------------------------------------------------------------------------

export type NarrationMode = 'purpose_code' | 'free_text';

export interface GroundTruthReceipt {
  currency: Currency;
  /** Transfer amount in integer minor units of `currency`. */
  amountMinor: Minor;
  /** ISO 8601 Gregorian calendar date, `YYYY-MM-DD`. */
  valueDateIso: string;
  senderName: string;
  /**
   * Null means the document does not print this field at all, which is a
   * different claim from "the field is empty". The scorer expects a null
   * prediction here, counts a non-null one as a fabrication, and a
   * correctly-predicted null as correct — so the four nullable fields below
   * are the entire omission and fabrication surface of the corpus.
   */
  senderAccount: string | null;
  beneficiaryName: string;
  beneficiaryAccount: string | null;
  /** Compact, upper-case, mod-97 valid. Always printed. */
  beneficiaryIban: string;
  reference: string;
  narration: string | null;
  /**
   * Which narration mode this document uses. Scored by exact match in
   * `purpose_code` mode and by the judge in `free_text` mode, so the judge's
   * denominator is the free-text subset only and is reported with its own n.
   */
  narrationMode: NarrationMode;
  /** Canonical order, one entry per label present. Never empty. */
  fees: GroundTruthFeeLine[];
  /**
   * Null when the document lists the fee lines but prints no total.
   *
   * The arithmetic checks still work in that case, because they fall back to
   * summing the lines — which is the right behaviour anyway: a document that
   * does not state a total cannot have stated a wrong one.
   */
  totalFeesMinor: Minor | null;
  totalDebitedMinor: Minor;
  /** Where the generator rendered each field, in the same convention as above. */
  boxes: Readonly<Record<BoxableField, BoundingBox>>;
}

// ---------------------------------------------------------------------------
// Extraction output
// ---------------------------------------------------------------------------

/**
 * Property order is part of the contract, not cosmetic.
 *
 * Decoding is autoregressive, so a token once emitted cannot be revised. A
 * field placed before the evidence it depends on is committed to before the
 * model has read that evidence. The order here is therefore
 * **identity → evidence → derived**: verbatim readings first, then the
 * transfer amount and the individual fee lines, then the two totals that are
 * functions of them.
 *
 * This order is also handed to the provider as `propertyOrdering`, and it is
 * hashed into the prompt hash so a reordering shows up as a new row rather
 * than as drift inside an existing one.
 */
export const EXTRACTION_FIELD_ORDER = [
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
  'boxes',
] as const;

const nullableString = (description: string) => z.string().nullable().describe(description);

export const extractedFeeLineSchema = z.strictObject({
  label: z
    .string()
    .describe('The fee line label exactly as printed on the document, in its original language'),
  amount: z.string().describe('The fee amount exactly as printed, digits and separators unchanged'),
});

/**
 * Fee labels stay free-text in **every** version, including the constrained
 * ones.
 *
 * Constraining the label to an enum would be a legitimate intervention, but a
 * separate one. If v0 had to align Arabic printed labels and v1 onward got a
 * canonical enum for free, the alignment task would differ between rows and
 * the accuracy delta attributed to constrained decoding would be partly an
 * easier task. Mapping the printed label to a canonical `FeeLabel` is the
 * scorer's job, through a bilingual lexicon, in all versions alike.
 */
export const extractionOutputSchema = z.strictObject({
  reference: nullableString('The transaction reference or transaction number, as printed'),
  valueDate: nullableString('The value date exactly as printed, in whatever calendar and format'),
  currency: nullableString('The currency as printed, whether an ISO code or a written name'),
  senderName: nullableString('The name of the sending party, as printed'),
  senderAccount: nullableString('The sending account number, as printed'),
  beneficiaryName: nullableString('The name of the receiving party, as printed'),
  beneficiaryAccount: nullableString('The receiving account number, as printed'),
  beneficiaryIban: nullableString('The beneficiary IBAN, as printed, including any grouping'),
  narration: nullableString(
    'The narration, purpose or remarks text, verbatim and in its original language',
  ),
  amount: nullableString('The transfer amount as printed, digits and separators unchanged'),
  fees: z
    .array(extractedFeeLineSchema)
    .describe('One entry per fee line printed on the document. Empty array if none are shown'),
  totalFees: nullableString('The total fees figure as printed, if the document states one'),
  totalDebited: nullableString('The total amount debited as printed, if the document states one'),
  boxes: z
    .strictObject(
      Object.fromEntries(BOXABLE_FIELDS.map((f) => [f, boxSchema.nullable()])) as {
        [K in BoxableField]: z.ZodNullable<typeof boxSchema>;
      },
    )
    .describe('Bounding box per field, null where the field is not present on the page'),
});

export type ExtractionOutput = z.infer<typeof extractionOutputSchema>;
export type ExtractedFeeLine = z.infer<typeof extractedFeeLineSchema>;

/**
 * The currency codes the corpus contains, re-exported so the generator and the
 * scorer's lexicon cannot drift apart.
 */
export const CORPUS_CURRENCIES: readonly Currency[] = CURRENCIES;
