import { describe, expect, it } from 'vitest';
import {
  checkIban,
  compactIban,
  composeIban,
  formatIbanGrouped,
  IBAN_COUNTRIES,
  IBAN_COUNTRY_CODES,
  ibanMod97,
  isValidIban,
} from './iban.ts';

describe('mod-97', () => {
  it('accepts published example IBANs', () => {
    // Registry examples, which exist precisely so an implementation can be
    // checked without trusting its own generator.
    expect(isValidIban('SA0380000000608010167519')).toBe(true);
    expect(isValidIban('AE070331234567890123456')).toBe(true);
    expect(isValidIban('KW81CBKU0000000000001234560101')).toBe(true);
    expect(isValidIban('BH67BMAG00001299123456')).toBe(true);
    expect(isValidIban('QA58DOHB00001234567890ABCDEFG')).toBe(true);
    expect(isValidIban('EG380019000500000000263180002')).toBe(true);
  });

  it('leaves remainder 1 for a valid IBAN', () => {
    expect(ibanMod97('SA0380000000608010167519')).toBe(1);
  });

  it('rejects a single transposed digit', () => {
    expect(isValidIban('SA0380000000608010167591')).toBe(false);
  });

  it('accepts grouped and lower-case input', () => {
    expect(isValidIban('sa03 8000 0000 6080 1016 7519')).toBe(true);
    expect(compactIban('sa03 8000-0000')).toBe('SA0380000000');
  });
});

describe('check reasons are distinguishable', () => {
  it.each([
    ['', 'empty'],
    ['SA03٨٠٠٠٠٠٠٠٦٠٨٠١٠١٦٧٥١٩', 'bad-charset'],
    ['ZZ0380000000608010167519', 'unknown-country'],
    ['SA038000000060801016751', 'bad-length'],
    ['SA0480000000608010167519', 'bad-checksum'],
  ])('%s is %s', (input, reason) => {
    expect(checkIban(input).reason).toBe(reason);
  });

  it('separates a malformed value from one that merely fails the checksum', () => {
    // The routing trigger cares about this distinction: a bad-charset IBAN
    // means the normalisation chain did not run, which is a different bug from
    // the model misreading a digit.
    expect(checkIban('SA03٨٠٠٠').reason).toBe('bad-charset');
    expect(checkIban('SA0480000000608010167519').reason).toBe('bad-checksum');
  });
});

describe('composition', () => {
  it('computes check digits that validate, for every country in the corpus', () => {
    for (const country of IBAN_COUNTRY_CODES) {
      const bbanLength = IBAN_COUNTRIES[country].length - 4;
      const bban = '1'.repeat(bbanLength);
      const iban = composeIban(country, bban);
      expect(iban).toHaveLength(IBAN_COUNTRIES[country].length);
      expect(isValidIban(iban)).toBe(true);
    }
  });

  it('is exhaustive over the declared country list', () => {
    expect(IBAN_COUNTRY_CODES).toHaveLength(Object.keys(IBAN_COUNTRIES).length);
  });

  it('rejects a BBAN of the wrong length rather than padding it', () => {
    expect(() => composeIban('SA', '123')).toThrow(RangeError);
  });

  it('groups for printing without changing the value', () => {
    const iban = 'SA0380000000608010167519';
    expect(formatIbanGrouped(iban)).toBe('SA03 8000 0000 6080 1016 7519');
    expect(compactIban(formatIbanGrouped(iban))).toBe(iban);
  });
});
