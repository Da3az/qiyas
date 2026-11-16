import {
  BOXABLE_FIELDS,
  formatMinor,
  type BoundingBox,
  type BoxableField,
  type ExtractionOutput,
  type FeeLabel,
} from '@qiyas/schema';
import type { DocumentRecord } from '../generator/manifest.ts';

/**
 * The majority-class baseline: a predictor that never looks at the document.
 *
 * This row is the control, and it exists because of a property of the corpus
 * that would otherwise flatter every other row. Fee values come from a small
 * discrete menu, so a predictor that ignores the page entirely and emits the
 * modal fee is right about those fields a good share of the time. The same is
 * true of the currency, of whether a fee line is printed at all, and — more
 * than people expect — of *where* a field sits on the page, because the
 * templates put things in a small number of places.
 *
 * Publishing a 90% accuracy figure without saying that some of those points
 * are available for zero model calls is the kind of number this project exists
 * to stop trusting. **The baseline quantifies exactly how many points are
 * free.**
 *
 * It is fitted on the same corpus it is scored against, deliberately. That
 * makes it optimistically biased — and an upper bound is precisely what is
 * wanted here, because the claim being made is "no document-blind predictor
 * does better than this". A cross-validated version would understate the
 * floor and weaken the control.
 */

function modeOf<T>(values: readonly T[], key: (v: T) => string): T | null {
  const counts = new Map<string, { value: T; count: number }>();
  for (const value of values) {
    const k = key(value);
    const entry = counts.get(k) ?? { value, count: 0 };
    entry.count += 1;
    counts.set(k, entry);
  }
  let best: { value: T; count: number } | null = null;
  // Ties are broken by the first key in sorted order, so the baseline is
  // deterministic rather than depending on corpus iteration order.
  for (const k of [...counts.keys()].sort()) {
    const entry = counts.get(k);
    if (entry === undefined) continue;
    if (best === null || entry.count > best.count) best = entry;
  }
  return best?.value ?? null;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/**
 * The most common *printed* form, not the canonical one.
 *
 * The predictor has to emit what a model would emit — a printed string — or
 * the comparison would be running a different task for this row than for every
 * other one.
 */
function printedAmount(record: DocumentRecord): string {
  return formatMinor(record.truth.amountMinor, record.truth.currency);
}

export interface MajorityClassModel {
  prediction: ExtractionOutput;
  /** How the model was fitted, for the evidence file. */
  provenance: {
    documents: number;
    /** Fields the mode predicts non-null, and the share of documents that agree. */
    modeShare: Record<string, number>;
  };
}

export function fitMajorityClass(records: readonly DocumentRecord[]): MajorityClassModel {
  const share = (matches: number) => (records.length === 0 ? 0 : matches / records.length);
  const modeShare: Record<string, number> = {};

  const pickScalar = (name: string, get: (r: DocumentRecord) => string | null): string | null => {
    const values = records.map(get);
    // Null is itself a candidate: if most documents do not print a field, the
    // strongest document-blind answer is to say nothing. Not modelling that
    // would understate the floor.
    const mode = modeOf(values, (v) => (v === null ? '\u0000null' : v));
    modeShare[name] = share(values.filter((v) => v === mode).length);
    return mode ?? null;
  };

  const feeLabels = records.map((r) =>
    r.truth.fees
      .map((f) => f.label)
      .sort()
      .join(','),
  );
  const modalLabelSet = modeOf(feeLabels, (v) => v) ?? '';
  modeShare['feeLabelSet'] = share(feeLabels.filter((v) => v === modalLabelSet).length);

  const fees: ExtractionOutput['fees'] = [];
  for (const label of modalLabelSet === '' ? [] : (modalLabelSet.split(',') as FeeLabel[])) {
    const amounts = records
      .flatMap((r) => r.truth.fees.filter((f) => f.label === label).map((f) => ({ r, f })))
      .map(({ r, f }) => formatMinor(f.amountMinor, r.truth.currency));
    const modal = modeOf(amounts, (v) => v);
    if (modal === null) continue;
    modeShare[`fee:${label}`] =
      amounts.length === 0 ? 0 : amounts.filter((a) => a === modal).length / amounts.length;
    // The label is emitted in its canonical English form; the scorer maps
    // printed labels through the same lexicon for every row, so this is the
    // same task the model faces.
    fees.push({ label, amount: modal });
  }

  // Per-field median box. The templates put each field in a small number of
  // places, so this is a real floor under the localisation metric — and
  // without it a reader would have no way to tell how much of that metric is
  // the model grounding its answer rather than the layout being predictable.
  const boxes: Record<string, BoundingBox | null> = {};
  for (const field of BOXABLE_FIELDS) {
    const observed = records
      .map((r) => r.boxes[field])
      .filter((b): b is BoundingBox => b !== undefined);
    if (observed.length === 0) {
      boxes[field] = null;
      continue;
    }
    boxes[field] = [
      Math.round(median(observed.map((b) => b[0]))),
      Math.round(median(observed.map((b) => b[1]))),
      Math.round(median(observed.map((b) => b[2]))),
      Math.round(median(observed.map((b) => b[3]))),
    ];
    modeShare[`box:${field}`] = share(observed.length);
  }

  const prediction: ExtractionOutput = {
    reference: pickScalar('reference', (r) => r.truth.reference),
    valueDate: pickScalar('valueDate', (r) => r.truth.valueDateIso),
    currency: pickScalar('currency', (r) => r.truth.currency),
    senderName: pickScalar('senderName', (r) => r.truth.senderName),
    senderAccount: pickScalar('senderAccount', (r) => r.truth.senderAccount),
    beneficiaryName: pickScalar('beneficiaryName', (r) => r.truth.beneficiaryName),
    beneficiaryAccount: pickScalar('beneficiaryAccount', (r) => r.truth.beneficiaryAccount),
    beneficiaryIban: pickScalar('beneficiaryIban', (r) => r.truth.beneficiaryIban),
    narration: pickScalar('narration', (r) => r.truth.narration),
    amount: pickScalar('amount', (r) => printedAmount(r)),
    fees,
    totalFees: pickScalar('totalFees', (r) =>
      r.truth.totalFeesMinor === null
        ? null
        : formatMinor(r.truth.totalFeesMinor, r.truth.currency),
    ),
    totalDebited: pickScalar('totalDebited', (r) =>
      formatMinor(r.truth.totalDebitedMinor, r.truth.currency),
    ),
    boxes: boxes as ExtractionOutput['boxes'],
  };

  return { prediction, provenance: { documents: records.length, modeShare } };
}

/**
 * The baseline's cost, stated rather than implied: **zero**.
 *
 * No model call, no tokens, no latency beyond reading the corpus. That is what
 * makes it a floor rather than a competitor.
 */
export const MAJORITY_CLASS_COST_USD = 0;

export type { BoxableField };
