import { isCurrency, type Currency } from './currency.ts';
import { applyChain, type StepName } from './normalise.ts';
import { FEE_LABELS, type FeeLabel } from './receipt.ts';

/**
 * Text comparison, and the two bilingual lexicons the scorer needs.
 *
 * The lexicons exist because the extraction schema asks for labels and
 * currencies **as printed**, in the document's own language. Constraining
 * either to an enum would be a legitimate intervention but a different one,
 * and it would make v0's alignment task harder than v1's, so part of the
 * measured gain from constrained decoding would really be an easier task.
 * Mapping printed text to a canonical token is therefore the scorer's job, the
 * same way in every version.
 */

// ---------------------------------------------------------------------------
// Similarity
// ---------------------------------------------------------------------------

/** Levenshtein distance, two rolling rows. */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const aChars = [...a];
  const bChars = [...b];
  let prev = new Array<number>(bChars.length + 1);
  let curr = new Array<number>(bChars.length + 1);
  for (let j = 0; j <= bChars.length; j += 1) prev[j] = j;

  for (let i = 1; i <= aChars.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= bChars.length; j += 1) {
      const cost = aChars[i - 1] === bChars[j - 1] ? 0 : 1;
      curr[j] = Math.min((prev[j] ?? 0) + 1, (curr[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[bChars.length] ?? 0;
}

/**
 * Similarity in [0, 1]. Used only for human names, which wrap across lines on
 * narrow templates and legitimately vary in internal whitespace. Every other
 * field is exact — a tolerance on an account number or an amount would hide
 * exactly the error this project is built to count.
 */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const longest = Math.max([...a].length, [...b].length);
  if (longest === 0) return 1;
  return 1 - levenshtein(a, b) / longest;
}

// ---------------------------------------------------------------------------
// Lexicon matching
// ---------------------------------------------------------------------------

/**
 * Fold a printed label to a comparison key: case-insensitive, Arabic variants
 * folded, and everything that is not a letter or digit removed. The
 * punctuation strip is what lets `ر.س` and `ر س` both reach `رس`.
 */
export function lexiconKey(s: string): string {
  return applyChain(s, LEXICON_CHAIN)
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();
}

/**
 * Reuses the named steps rather than re-implementing the folds.
 *
 * The first version of this function inlined its own copies of the Arabic
 * character classes, and one of them was wrong in a way nothing visible
 * revealed: it matched Arabic letters as well as combining marks, so every
 * Arabic label folded to the empty string and the lexicon silently matched
 * nothing. Composing the audited steps removes the possibility of two
 * definitions of "fold an alef" drifting apart.
 */
const LEXICON_CHAIN: readonly StepName[] = [
  'nfkc',
  'arabicPresentationForms',
  'stripArabicDiacritics',
  'foldAlefVariants',
  'foldAlefMaqsura',
  'foldTaMarbuta',
  'foldHamzaCarriers',
  'stripTatweel',
];

interface Lexicon<T extends string> {
  /** Longest key first, so `ريال سعودي` wins over `ريال`. */
  entries: ReadonlyArray<{ key: string; value: T; printed: string }>;
}

function buildLexicon<T extends string>(table: Readonly<Record<T, readonly string[]>>): Lexicon<T> {
  const entries: Array<{ key: string; value: T; printed: string }> = [];
  for (const [value, printedForms] of Object.entries(table) as Array<[T, readonly string[]]>) {
    for (const printed of printedForms) {
      entries.push({ key: lexiconKey(printed), value, printed });
    }
  }
  entries.sort((a, b) => b.key.length - a.key.length);
  return { entries };
}

function lookup<T extends string>(lex: Lexicon<T>, raw: string): T | null {
  const key = lexiconKey(raw);
  if (key === '') return null;
  for (const entry of lex.entries) {
    if (entry.key === key) return entry.value;
  }
  // Fall back to containment, longest key first. A printed label is often
  // longer than the lexicon form — `VAT 15%` or `رسوم التحويل البنكي`.
  for (const entry of lex.entries) {
    if (entry.key.length >= 2 && key.includes(entry.key)) return entry.value;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Fee labels
// ---------------------------------------------------------------------------

export const FEE_LABEL_FORMS: Readonly<Record<FeeLabel, readonly string[]>> = {
  transfer_fee: [
    'Transfer Fee',
    'Transfer Fees',
    'Transfer Charges',
    'Bank Charges',
    'Commission',
    'رسوم التحويل',
    'عمولة التحويل',
    'رسوم الحوالة',
    'عمولة',
  ],
  vat: [
    'VAT',
    'VAT 15%',
    'Value Added Tax',
    'ضريبة القيمة المضافة',
    'القيمة المضافة',
    'ضريبه القيمه المضافه',
    'ض.ق.م',
  ],
  swift_fee: ['SWIFT Fee', 'SWIFT Charges', 'Wire Fee', 'رسوم سويفت', 'رسوم السويفت'],
  correspondent_fee: [
    'Correspondent Bank Fee',
    'Correspondent Charges',
    'Correspondent Fee',
    'رسوم البنك المراسل',
    'رسوم المراسل',
  ],
};

const FEE_LEXICON = buildLexicon(FEE_LABEL_FORMS);

/**
 * Map a printed fee label to its canonical token, or null when it matches
 * nothing in the lexicon.
 *
 * A null here is not silently discarded. The fee-array comparator counts an
 * unmappable label as a line the model produced that ground truth does not
 * have, which is the correct accounting: a fee line with a label nobody can
 * identify is not evidence that the amount was read correctly.
 */
export function canonicalFeeLabel(printed: string): FeeLabel | null {
  return lookup(FEE_LEXICON, printed);
}

/** Guard for a value that is already canonical, e.g. from ground truth. */
export function isFeeLabel(v: string): v is FeeLabel {
  return (FEE_LABELS as readonly string[]).includes(v);
}

// ---------------------------------------------------------------------------
// Currencies
// ---------------------------------------------------------------------------

export const CURRENCY_FORMS: Readonly<Record<Currency, readonly string[]>> = {
  SAR: ['SAR', 'SR', 'Saudi Riyal', 'Saudi Riyals', 'ريال سعودي', 'ر.س', 'ريال'],
  AED: ['AED', 'UAE Dirham', 'Dirham', 'درهم إماراتي', 'د.إ', 'درهم'],
  USD: ['USD', 'US Dollar', 'USD $', 'US$', 'دولار أمريكي', 'دولار'],
  EUR: ['EUR', 'Euro', 'Euros', 'يورو'],
  GBP: ['GBP', 'Pound Sterling', 'Sterling', 'جنيه إسترليني', 'إسترليني'],
  KWD: ['KWD', 'Kuwaiti Dinar', 'دينار كويتي', 'د.ك', 'دينار'],
  JPY: ['JPY', 'Japanese Yen', 'Yen', 'ين ياباني', 'ين'],
};

const CURRENCY_LEXICON = buildLexicon(CURRENCY_FORMS);

/**
 * Map printed currency text to an ISO 4217 code.
 *
 * Bare symbols (`$`, `€`, `£`, `¥`) are deliberately absent from the lexicon.
 * `$` alone does not identify a currency, and resolving it to USD would credit
 * the model for a reading it did not make. The generator always prints either
 * a code or a written name.
 */
export function canonicalCurrency(printed: string): Currency | null {
  const trimmed = printed.trim().toUpperCase();
  if (trimmed.length === 3 && isCurrency(trimmed)) return trimmed;
  return lookup(CURRENCY_LEXICON, printed);
}
