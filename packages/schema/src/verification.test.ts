import { describe, expect, it } from 'vitest';
import type { BoundingBox } from './receipt.ts';
import {
  CHECK_IDS,
  INDEPENDENT_CHECK_IDS,
  overlappingCheckPairs,
  runChecks,
  verdict,
  VERIFICATION_CHECKS,
  type VerifiableExtraction,
} from './verification.ts';

const box = (b: BoundingBox) => b;

function base(): VerifiableExtraction {
  return {
    currency: 'SAR',
    amountMinor: 1_250_000,
    totalFeesMinor: 1_725,
    totalDebitedMinor: 1_251_725,
    feesMinor: { transfer_fee: 1_500, vat: 225 },
    beneficiaryIban: 'SA0380000000608010167519',
    boxes: { amount: box([100, 100, 140, 300]) },
    requiredPresent: { amount: true, beneficiaryIban: true },
  };
}

describe('the independence claim is checked, not asserted', () => {
  // "Three of four checks passed" double-counts evidence when the checks share
  // variables: one wrong amount fails all of them. This test is what makes the
  // declared independent set a fact rather than a comment.
  it('has a pairwise variable-disjoint independent set', () => {
    expect(overlappingCheckPairs(INDEPENDENT_CHECK_IDS)).toEqual([]);
  });

  it('contains the checks that actually are independent', () => {
    expect([...INDEPENDENT_CHECK_IDS].sort()).toEqual([
      'boxes_in_page',
      'debit_identity',
      'iban_mod97',
      'vat_rate',
    ]);
  });

  it('finds the known overlaps among the full set, so the test can fail', () => {
    const overlaps = overlappingCheckPairs(CHECK_IDS).map(([a, b]) => `${a}+${b}`);
    // fee_sum shares fee lines with vat_rate and totalFees with debit_identity,
    // which is exactly why it is excluded from the independent set.
    expect(overlaps).toContain('vat_rate+fee_sum');
    expect(overlaps).toContain('debit_identity+fee_sum');
  });

  it('declares every check with a non-empty variable set', () => {
    for (const id of CHECK_IDS) {
      expect(VERIFICATION_CHECKS[id].variables.length).toBeGreaterThan(0);
    }
  });
});

describe('checks on a correct extraction', () => {
  it('passes everything', () => {
    const v = verdict(runChecks(base()));
    expect(v.escalate).toBe(false);
    expect(v.independentPassed).toBe(4);
    expect(v.independentApplicable).toBe(4);
  });
});

describe('a missing value is not a failure', () => {
  // If a null counted as a failed check, the escalation rate would become a
  // function of the omission rate, and the escalation rate is the number that
  // decides whether routing saves money.
  it('reports not-applicable when the IBAN is absent', () => {
    const e = { ...base(), beneficiaryIban: null };
    const r = runChecks(e).find((x) => x.id === 'iban_mod97');
    expect(r?.outcome).toBe('not-applicable');
  });

  it('shrinks the independent denominator rather than counting a failure', () => {
    const e: VerifiableExtraction = {
      ...base(),
      beneficiaryIban: null,
      boxes: {},
    };
    const v = verdict(runChecks(e));
    expect(v.independentApplicable).toBe(2);
    expect(v.independentPassed).toBe(2);
    expect(v.escalate).toBe(false);
  });
});

describe('checks catch the errors they exist for', () => {
  it('fails the checksum on a transposed IBAN digit', () => {
    const e = { ...base(), beneficiaryIban: 'SA0380000000608010167591' };
    const v = verdict(runChecks(e));
    expect(v.escalate).toBe(true);
    expect(v.escalationReasons.join(' ')).toContain('iban_mod97');
  });

  it('fails the VAT rate when the VAT line is wrong', () => {
    const e = { ...base(), feesMinor: { transfer_fee: 1_500, vat: 200 } };
    const r = runChecks(e).find((x) => x.id === 'vat_rate');
    expect(r?.outcome).toBe('fail');
    expect(r?.detail).toContain('225');
  });

  it('fails the debit identity when the total is wrong', () => {
    const e = { ...base(), totalDebitedMinor: 1_250_000 };
    const r = runChecks(e).find((x) => x.id === 'debit_identity');
    expect(r?.outcome).toBe('fail');
  });

  it('expects no VAT line on a non-SAR transfer', () => {
    const noVat: VerifiableExtraction = {
      ...base(),
      currency: 'USD',
      feesMinor: { transfer_fee: 1_500 },
      totalFeesMinor: 1_500,
      totalDebitedMinor: 1_251_500,
    };
    expect(runChecks(noVat).find((x) => x.id === 'vat_rate')?.outcome).toBe('pass');

    const spuriousVat = { ...noVat, feesMinor: { transfer_fee: 1_500, vat: 225 } };
    expect(runChecks(spuriousVat).find((x) => x.id === 'vat_rate')?.outcome).toBe('fail');
  });

  it('rejects a box outside the page or with zero area', () => {
    const outside = { ...base(), boxes: { amount: box([100, 100, 140, 1200]) } };
    expect(runChecks(outside).find((x) => x.id === 'boxes_in_page')?.outcome).toBe('fail');

    const degenerate = { ...base(), boxes: { amount: box([100, 100, 100, 300]) } };
    expect(runChecks(degenerate).find((x) => x.id === 'boxes_in_page')?.outcome).toBe('fail');
  });

  it('escalates on a dependent check without crediting it as evidence', () => {
    const e = { ...base(), totalFeesMinor: 9_999, totalDebitedMinor: 1_259_999 };
    const v = verdict(runChecks(e));
    expect(v.escalate).toBe(true);
    expect(v.escalationReasons.join(' ')).toContain('fee_sum');
    // debit_identity still holds against the stated total fees, so the
    // independent count is untouched by the dependent failure.
    expect(v.independentPassed).toBe(4);
  });

  it('escalates when a field the document always prints came back null', () => {
    const e = { ...base(), requiredPresent: { amount: true, beneficiaryIban: false } };
    const v = verdict(runChecks(e));
    expect(v.escalate).toBe(true);
    expect(v.escalationReasons.join(' ')).toContain('required_present');
  });
});
