import { formatMinor, type Currency } from '@qiyas/schema';
import type { DigitScript } from './corpus-spec.ts';

/**
 * Rendering numbers the way the document prints them.
 *
 * Written by hand rather than through `Intl.NumberFormat` on purpose. `Intl`
 * resolves grouping, separator characters and the digit set from the runtime's
 * bundled ICU data, so a Node upgrade could change what the corpus looks like
 * with no code change — and the rendered pixels are a committed artifact whose
 * hash is asserted. The whole point of pinning the corpus is defeated if the
 * digits inside it come from a moving table.
 *
 * It also means the exact characters are visible here: U+0660-0669 for digits,
 * U+066C between thousands, U+066B before the fraction.
 */

const ARABIC_INDIC_ZERO = 0x0660;

/** U+066B ARABIC DECIMAL SEPARATOR. */
export const AR_DECIMAL = '٫';
/** U+066C ARABIC THOUSANDS SEPARATOR. */
export const AR_THOUSANDS = '٬';

export function toArabicIndicDigits(s: string): string {
  return s.replace(/[0-9]/g, (d) => String.fromCodePoint(ARABIC_INDIC_ZERO + Number(d)));
}

function groupThousands(whole: string, separator: string): string {
  let out = '';
  for (let i = 0; i < whole.length; i += 1) {
    if (i > 0 && (whole.length - i) % 3 === 0) out += separator;
    out += whole[i];
  }
  return out;
}

export interface MoneyRenderOptions {
  script: DigitScript;
  /** Whether to print thousands separators at all. Some templates do not. */
  grouped: boolean;
}

/**
 * Render minor units as the document prints them.
 *
 * The decimal separator is the higher-risk parse than the digits on a
 * financial document: reading U+066C as a decimal point moves the amount by
 * three orders of magnitude and the result still looks like a plausible
 * number. So the two separators are chosen independently of the digit set and
 * both are exercised.
 */
export function renderMoney(
  minor: number,
  currency: Currency,
  options: MoneyRenderOptions,
): string {
  const plain = formatMinor(minor, currency);
  const [whole = '', fraction] = plain.split('.');
  const arabic = options.script === 'arabic-indic';
  const thousandsSep = arabic ? AR_THOUSANDS : ',';
  const decimalSep = arabic ? AR_DECIMAL : '.';

  const groupedWhole = options.grouped ? groupThousands(whole, thousandsSep) : whole;
  const joined = fraction === undefined ? groupedWhole : `${groupedWhole}${decimalSep}${fraction}`;
  return arabic ? toArabicIndicDigits(joined) : joined;
}

/**
 * Render an account number in the document's digit script.
 *
 * Account numbers do follow the surrounding script on Arabic documents, unlike
 * IBANs — see below.
 */
export function renderAccount(account: string, script: DigitScript): string {
  return script === 'arabic-indic' ? toArabicIndicDigits(account) : account;
}

/**
 * IBANs are always printed with Western digits, grouped in fours.
 *
 * This is how the documents actually look, and it is also the interesting
 * case: an IBAN is a left-to-right run of Latin letters and European digits
 * sitting inside a right-to-left paragraph. European digits carry bidi class
 * EN and Arabic-Indic digits carry AN; both are *weak*, so their resolved
 * direction depends on the surrounding strong characters. That is the
 * mechanism behind reversed digit runs in mixed strings, and the IBAN,
 * reference number and amount-beside-currency-code are exactly where it bites.
 */
export function renderIban(compact: string): string {
  return (compact.match(/.{1,4}/g) ?? []).join(' ');
}
