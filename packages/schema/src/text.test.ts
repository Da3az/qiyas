import { describe, expect, it } from 'vitest';
import { CURRENCIES } from './currency.ts';
import { FEE_LABELS } from './receipt.ts';
import {
  canonicalCurrency,
  canonicalFeeLabel,
  CURRENCY_FORMS,
  FEE_LABEL_FORMS,
  isFeeLabel,
  levenshtein,
  lexiconKey,
  similarity,
} from './text.ts';

describe('similarity', () => {
  it('is 1 for identical strings and 0 for nothing in common', () => {
    expect(similarity('abc', 'abc')).toBe(1);
    expect(similarity('abc', 'xyz')).toBe(0);
  });

  it('counts code points, not UTF-16 units', () => {
    expect(levenshtein('مكة', 'مكه')).toBe(1);
    expect(similarity('مكة', 'مكه')).toBeCloseTo(2 / 3, 12);
  });

  it('is tight enough that a one-character account number change fails a name threshold', () => {
    // The 0.95 threshold exists for names wrapping across lines, not as a
    // general fuzziness allowance.
    expect(similarity('Abdulrahman Al-Qahtani', 'Abdulrahman Al-Qahtani ')).toBeGreaterThan(0.95);
    expect(similarity('12345678', '12345679')).toBeLessThan(0.95);
  });
});

describe('lexicon key', () => {
  it('folds punctuation so an abbreviated currency reaches its letters', () => {
    expect(lexiconKey('ر.س')).toBe(lexiconKey('ر س'));
    expect(lexiconKey('VAT 15%')).toBe('vat15');
  });

  it('folds the Arabic variants the locale chain folds', () => {
    expect(lexiconKey('ضريبة القيمة المضافة')).toBe(lexiconKey('ضريبه القيمه المضافه'));
  });
});

describe('fee labels', () => {
  it('maps every declared printed form to its canonical label', () => {
    for (const [label, forms] of Object.entries(FEE_LABEL_FORMS)) {
      for (const form of forms) expect(canonicalFeeLabel(form)).toBe(label);
    }
  });

  it('prefers the longest match, so a shared prefix does not win', () => {
    // Both Arabic fee labels start with رسوم; index or first-match ordering
    // would collapse them into one bucket and make the fee array unscoreable.
    expect(canonicalFeeLabel('رسوم التحويل')).toBe('transfer_fee');
    expect(canonicalFeeLabel('رسوم سويفت')).toBe('swift_fee');
    expect(canonicalFeeLabel('رسوم البنك المراسل')).toBe('correspondent_fee');
  });

  it('matches a label printed with extra words around it', () => {
    expect(canonicalFeeLabel('إجمالي رسوم التحويل')).toBe('transfer_fee');
    expect(canonicalFeeLabel('VAT (15%)')).toBe('vat');
  });

  it('returns null for a label it cannot identify, rather than guessing a bucket', () => {
    // The fee comparator counts an unmappable label as a line the model
    // produced that ground truth does not have. A fee line nobody can identify
    // is not evidence the amount was read correctly.
    expect(canonicalFeeLabel('Processing surcharge')).toBeNull();
    expect(canonicalFeeLabel('')).toBeNull();
  });

  it('recognises canonical labels coming back from ground truth', () => {
    for (const label of FEE_LABELS) expect(isFeeLabel(label)).toBe(true);
    expect(isFeeLabel('not_a_label')).toBe(false);
  });
});

describe('currencies', () => {
  it('has printed forms for every currency in the corpus', () => {
    for (const currency of CURRENCIES) {
      expect(CURRENCY_FORMS[currency].length).toBeGreaterThan(0);
    }
  });

  it('maps every declared printed form to its ISO code', () => {
    for (const [code, forms] of Object.entries(CURRENCY_FORMS)) {
      for (const form of forms) expect(canonicalCurrency(form)).toBe(code);
    }
  });

  it('distinguishes riyal, dirham and dinar', () => {
    expect(canonicalCurrency('ريال')).toBe('SAR');
    expect(canonicalCurrency('درهم')).toBe('AED');
    expect(canonicalCurrency('دينار')).toBe('KWD');
  });

  it('refuses a bare symbol, because it does not identify a currency', () => {
    // Resolving a lone "$" to USD would credit the model for a reading it
    // never made. The generator always prints a code or a written name.
    for (const symbol of ['$', '€', '£', '¥']) {
      expect(canonicalCurrency(symbol)).toBeNull();
    }
  });

  it('returns null for unknown text', () => {
    expect(canonicalCurrency('credits')).toBeNull();
  });
});
