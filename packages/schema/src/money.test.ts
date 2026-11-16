import { describe, expect, it } from 'vitest';
import { exponentOf, type Currency } from './currency.ts';
import {
  formatMinor,
  MoneyParseError,
  parseMinor,
  roundHalfAwayFromZero,
  tryParseMinor,
  vatOn,
} from './money.ts';
import { applyChain, LOCALE_NUMERIC_CHAIN, NAIVE_NUMERIC_CHAIN } from './normalise.ts';

describe('declared rounding mode', () => {
  it('rounds a half away from zero, which is the mode the generator declares', () => {
    expect(roundHalfAwayFromZero(5, 2)).toBe(3);
    expect(roundHalfAwayFromZero(-5, 2)).toBe(-3);
    expect(roundHalfAwayFromZero(4, 2)).toBe(2);
    expect(roundHalfAwayFromZero(7, 2)).toBe(4);
  });

  it('refuses non-integer input rather than silently going through a float', () => {
    expect(() => roundHalfAwayFromZero(1.5, 2)).toThrow(TypeError);
  });

  it('lands on the declared side of a VAT half', () => {
    // 15% of 1250 halalas is 187.5 exactly. The generator and the scorer must
    // agree which way it goes, or the VAT identity fails on correct documents.
    expect(vatOn(1250)).toBe(188);
    expect(vatOn(1500)).toBe(225);
    expect(vatOn(10)).toBe(2); // 1.5 -> 2
  });
});

describe('minor units across currency exponents', () => {
  const cases: Array<[Currency, string, number]> = [
    ['SAR', '12500.00', 1_250_000],
    ['SAR', '0.01', 1],
    ['KWD', '12.500', 12_500],
    ['KWD', '0.001', 1],
    ['JPY', '12500', 12_500],
    ['USD', '7.05', 705],
  ];

  it.each(cases)('parses %s %s to %i minor units', (currency, printed, minor) => {
    expect(parseMinor(printed, currency)).toBe(minor);
  });

  it.each(cases)('round-trips %s %s', (currency, printed, minor) => {
    expect(formatMinor(minor, currency)).toBe(printed);
  });

  it('exercises more than one exponent, so the conversion is not a hidden *100', () => {
    expect(new Set([exponentOf('SAR'), exponentOf('KWD'), exponentOf('JPY')]).size).toBe(3);
  });

  it('rejects more decimal places than the currency allows', () => {
    expect(() => parseMinor('12.345', 'SAR')).toThrow(MoneyParseError);
    expect(parseMinor('12.345', 'KWD')).toBe(12_345);
  });
});

describe('the comparator must not repair what it cannot read', () => {
  // This is the regression guard for a real class of scoring bug: a numeric
  // comparator that filters its input to `[0-9.-]` deletes Arabic-Indic digits
  // instead of failing on them, so a wrong amount compares equal to a right
  // one. Here the parse must *fail*, loudly, and the caller decides.
  const arabicAmount = '١٢٥٠٫٥٠';

  it('refuses an Arabic-Indic amount rather than stripping the digits', () => {
    expect(() => parseMinor(arabicAmount, 'SAR')).toThrow(MoneyParseError);
    expect(tryParseMinor(arabicAmount, 'SAR')).toBeNull();
  });

  it('does not let a stripped Arabic amount collide with an unrelated value', () => {
    // The shape of the bug: "0.5" vs an Arabic "1250.50" must never agree.
    const naive = applyChain(arabicAmount, NAIVE_NUMERIC_CHAIN);
    expect(tryParseMinor(naive, 'SAR')).toBeNull();
    expect(tryParseMinor('0.5', 'SAR')).toBe(50);
  });

  it('parses the same amount once the locale chain has run, which is the v2 delta', () => {
    const normalised = applyChain(arabicAmount, LOCALE_NUMERIC_CHAIN);
    expect(normalised).toBe('1250.50');
    expect(parseMinor(normalised, 'SAR')).toBe(125_050);
  });

  it('treats an Arabic thousands separator as grouping, not as a decimal point', () => {
    // Reading U+066C as a decimal point moves the value by three orders of
    // magnitude and the result still looks like a plausible amount.
    const grouped = applyChain('١٢٬٥٠٠٫٠٠', LOCALE_NUMERIC_CHAIN);
    expect(parseMinor(grouped, 'SAR')).toBe(1_250_000);
  });
});
