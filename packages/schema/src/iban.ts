/**
 * IBAN structure and the mod-97 checksum.
 *
 * This is the one field in the document that can be verified without asking a
 * model anything, which is why the document type was chosen. It does double
 * duty: a scoring convenience, and the escalation signal for Phase 7 routing.
 *
 * Implemented here rather than taken from a package because an invalid
 * ground-truth IBAN would make the validator reject the model's *correct*
 * extraction, and would inflate the escalation rate — the number that decides
 * whether routing saves money. The generator asserts mod-97 over the whole
 * corpus.
 */

/** ISO 13616 registry entries for the countries this corpus uses. */
export const IBAN_COUNTRIES = {
  /** Saudi Arabia: 2 digit bank code + 18 character account number. */
  SA: { length: 24, bankCodeLength: 2 },
  /** United Arab Emirates: 3 digit bank code + 16 digit account number. */
  AE: { length: 23, bankCodeLength: 3 },
  /** Kuwait: 4 character bank code + 22 character account number. */
  KW: { length: 30, bankCodeLength: 4 },
  /** Bahrain: 4 character bank code + 14 character account number. */
  BH: { length: 22, bankCodeLength: 4 },
  /** Qatar: 4 character bank code + 21 character account number. */
  QA: { length: 29, bankCodeLength: 4 },
  /** Egypt: 4 digit bank code + 21 digit account number. */
  EG: { length: 29, bankCodeLength: 4 },
} as const satisfies Record<string, { length: number; bankCodeLength: number }>;

export type IbanCountry = keyof typeof IBAN_COUNTRIES;

export const IBAN_COUNTRY_CODES = Object.keys(IBAN_COUNTRIES) as readonly IbanCountry[];

const A_CHAR_CODE = 'A'.charCodeAt(0);
const Z_CHAR_CODE = 'Z'.charCodeAt(0);

/**
 * Strip formatting and upper-case. Deliberately narrow: it removes ASCII
 * spaces and hyphens only. Unicode normalisation (Arabic-Indic digits, bidi
 * marks, tatweel) is the normalisation chain's job, not this function's — if
 * this swallowed those too, the locale intervention in Phase 6 would have no
 * measurable surface in the IBAN field.
 */
export function compactIban(raw: string): string {
  return raw.replace(/[\s-]/g, '').toUpperCase();
}

/**
 * Mod-97-10 per ISO 7064, computed with a running remainder so no
 * arbitrary-precision arithmetic is needed. A valid IBAN leaves remainder 1.
 */
export function ibanMod97(compact: string): number {
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    let chunk: string;
    if (code >= A_CHAR_CODE && code <= Z_CHAR_CODE) {
      chunk = String(code - A_CHAR_CODE + 10);
    } else if (ch >= '0' && ch <= '9') {
      chunk = ch;
    } else {
      return Number.NaN;
    }
    for (const digit of chunk) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
  }
  return remainder;
}

export interface IbanCheckResult {
  valid: boolean;
  /** Set when the string is structurally unusable, so the caller can tell a
   * malformed value from one that merely fails the checksum. */
  reason?: 'empty' | 'bad-charset' | 'unknown-country' | 'bad-length' | 'bad-checksum';
}

export function checkIban(raw: string): IbanCheckResult {
  const compact = compactIban(raw);
  if (compact.length === 0) return { valid: false, reason: 'empty' };
  if (!/^[A-Z0-9]+$/.test(compact)) return { valid: false, reason: 'bad-charset' };
  if (!/^[A-Z]{2}\d{2}/.test(compact)) return { valid: false, reason: 'bad-charset' };

  const country = compact.slice(0, 2);
  if (!Object.hasOwn(IBAN_COUNTRIES, country)) return { valid: false, reason: 'unknown-country' };
  const spec = IBAN_COUNTRIES[country as IbanCountry];
  if (compact.length !== spec.length) return { valid: false, reason: 'bad-length' };

  return ibanMod97(compact) === 1 ? { valid: true } : { valid: false, reason: 'bad-checksum' };
}

export function isValidIban(raw: string): boolean {
  return checkIban(raw).valid;
}

/**
 * Build an IBAN from a country and a BBAN body, computing the check digits.
 *
 * The check digits are derived, never chosen: set them to "00", take mod-97 of
 * the result, and the correct digits are 98 minus that remainder.
 */
export function composeIban(country: IbanCountry, bban: string): string {
  const spec = IBAN_COUNTRIES[country];
  const expectedBbanLength = spec.length - 4;
  if (bban.length !== expectedBbanLength) {
    throw new RangeError(
      `${country} BBAN must be ${expectedBbanLength} characters, got ${bban.length}`,
    );
  }
  if (!/^[A-Z0-9]+$/.test(bban)) {
    throw new RangeError(`${country} BBAN must be upper-case alphanumeric, got ${bban}`);
  }
  const checkDigits = (98 - ibanMod97(`${country}00${bban}`)).toString().padStart(2, '0');
  return `${country}${checkDigits}${bban}`;
}

/** Group an IBAN into the four-character blocks banks print. */
export function formatIbanGrouped(compact: string): string {
  return (compact.match(/.{1,4}/g) ?? []).join(' ');
}
