import { exponentOf, VAT_DENOMINATOR, VAT_NUMERATOR, type Currency } from './currency.ts';

/**
 * Money is an integer count of minor units everywhere inside this project.
 * Nothing holds a monetary value as a float, so no comparison ever needs a
 * tolerance and no sum ever drifts.
 */
export type Minor = number;

export class MoneyParseError extends Error {
  readonly input: string;
  constructor(input: string, reason: string) {
    super(`cannot parse money from ${JSON.stringify(input)}: ${reason}`);
    this.name = 'MoneyParseError';
    this.input = input;
  }
}

/**
 * The single declared rounding mode for the whole project: **half away from
 * zero** (commonly "half up" for positive values).
 *
 * This is declared rather than inherited because 15% of a fee does not always
 * land on a whole minor unit — 15% of 1_500 halalas is 225 exactly, but 15% of
 * 1_250 is 187.5. Both the generator and the scorer must land on the same side
 * of that .5 or the VAT identity fails on documents that are in fact correct.
 */
export function roundHalfAwayFromZero(numerator: number, denominator: number): number {
  if (!Number.isInteger(numerator) || !Number.isInteger(denominator)) {
    throw new TypeError('roundHalfAwayFromZero takes integers only');
  }
  const sign = Math.sign(numerator) * Math.sign(denominator) || 1;
  const a = Math.abs(numerator);
  const b = Math.abs(denominator);
  return sign * Math.floor((2 * a + b) / (2 * b));
}

/** VAT on a base amount of minor units, using the declared rounding mode. */
export function vatOn(baseMinor: Minor): Minor {
  return roundHalfAwayFromZero(baseMinor * VAT_NUMERATOR, VAT_DENOMINATOR);
}

/**
 * Render minor units as a plain Western-digit decimal with no grouping.
 * Template-level presentation (grouping separators, Arabic-Indic digits) is
 * applied separately by the generator; this is the canonical form.
 */
export function formatMinor(minor: Minor, currency: Currency): string {
  const exp = exponentOf(currency);
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor)
    .toString()
    .padStart(exp + 1, '0');
  if (exp === 0) return `${sign}${abs}`;
  return `${sign}${abs.slice(0, abs.length - exp)}.${abs.slice(abs.length - exp)}`;
}

/**
 * Parse a decimal string that has already been through the normalisation chain
 * (Western digits, `.` decimal point, no grouping separators) into minor units.
 *
 * Throws rather than returning null: a value that reached here and still cannot
 * be parsed is a scorer bug or a genuinely unparseable model output, and the
 * caller must decide which. Silently yielding 0 would corrupt the one metric
 * this project exists to keep clean.
 */
export function parseMinor(input: string, currency: Currency): Minor {
  const exp = exponentOf(currency);
  const text = input.trim();
  const m = /^(-?)(\d+)(?:\.(\d*))?$/.exec(text);
  if (!m) throw new MoneyParseError(input, 'not a plain decimal');
  const [, sign = '', whole = '', frac = ''] = m;
  if (frac.length > exp) {
    throw new MoneyParseError(input, `${frac.length} decimal places, currency allows ${exp}`);
  }
  const scaled = `${whole}${frac.padEnd(exp, '0')}`;
  const value = Number(scaled);
  if (!Number.isSafeInteger(value)) throw new MoneyParseError(input, 'exceeds safe integer range');
  return sign === '-' ? -value : value;
}

/** Non-throwing variant for the scoring path, where a failure is an outcome. */
export function tryParseMinor(input: string, currency: Currency): Minor | null {
  try {
    return parseMinor(input, currency);
  } catch {
    return null;
  }
}
