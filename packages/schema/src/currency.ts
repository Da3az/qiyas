/**
 * Currencies the corpus uses, with their ISO 4217 minor-unit exponent.
 *
 * KWD (3) and JPY (0) are present on purpose. If every currency had exponent 2
 * the minor-unit conversion would be a single hard-coded `* 100` and the
 * "money as integer minor units" claim would never be exercised by a test.
 */
export const CURRENCY_EXPONENT = {
  SAR: 2,
  AED: 2,
  USD: 2,
  EUR: 2,
  GBP: 2,
  KWD: 3,
  JPY: 0,
} as const satisfies Record<string, number>;

export type Currency = keyof typeof CURRENCY_EXPONENT;

export const CURRENCIES = Object.keys(CURRENCY_EXPONENT) as readonly Currency[];

export function isCurrency(v: string): v is Currency {
  return Object.hasOwn(CURRENCY_EXPONENT, v);
}

export function exponentOf(currency: Currency): number {
  return CURRENCY_EXPONENT[currency];
}

/**
 * VAT applies to the issuing bank's own fees only when the transfer is
 * domestic, which in this corpus means the document currency is SAR. Saudi
 * standard-rate VAT is 15%.
 *
 * Expressed as a rational so the generator and the scorer round the same way
 * without ever touching a float.
 */
export const VAT_NUMERATOR = 15;
export const VAT_DENOMINATOR = 100;

export function vatApplies(currency: Currency): boolean {
  return currency === 'SAR';
}
