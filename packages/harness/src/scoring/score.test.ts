import { describe, expect, it } from 'vitest';
import {
  FIELD_SPEC,
  LOCALE_NORMALISER,
  TOTAL_FIELD_WEIGHT,
  type BoundingBox,
  type BoxableField,
  type ExtractionOutput,
  type GroundTruthReceipt,
} from '@qiyas/schema';
import { aggregate, expectedScalar, perFieldAccuracy, scoreDocument } from './score.ts';

const truth: Omit<GroundTruthReceipt, 'boxes'> = {
  currency: 'SAR',
  amountMinor: 1_250_000,
  valueDateIso: '2026-03-14',
  senderName: 'Fahad Al-Harbi',
  senderAccount: '12345678901',
  beneficiaryName: 'Noura Al-Malki',
  beneficiaryAccount: '98765432109',
  beneficiaryIban: 'SA0380000000608010167519',
  reference: 'TRX1234ABC',
  narration: 'SALA',
  narrationMode: 'purpose_code',
  fees: [
    { label: 'transfer_fee', amountMinor: 1_500 },
    { label: 'vat', amountMinor: 225 },
  ],
  totalFeesMinor: 1_725,
  totalDebitedMinor: 1_251_725,
};

// Mutable tuple: the Zod schema infers a mutable tuple for the wire type,
// while the domain type is readonly. A readonly tuple is assignable to a
// mutable parameter but not the other way round, so construction sites use
// the mutable form and widen to BoundingBox where they are read.
const box = (y: number, x: number): [number, number, number, number] => [y, x, y + 20, x + 100];

const expectedBoxes: Partial<Record<BoxableField, BoundingBox>> = {
  amount: box(100, 100),
  reference: box(140, 100),
};

function perfectPrediction(): ExtractionOutput {
  return {
    reference: 'TRX1234ABC',
    valueDate: '2026-03-14',
    currency: 'SAR',
    senderName: 'Fahad Al-Harbi',
    senderAccount: '12345678901',
    beneficiaryName: 'Noura Al-Malki',
    beneficiaryAccount: '98765432109',
    beneficiaryIban: 'SA03 8000 0000 6080 1016 7519',
    narration: 'SALA',
    amount: '12,500.00',
    fees: [
      { label: 'Transfer Fee', amount: '15.00' },
      { label: 'VAT', amount: '2.25' },
    ],
    totalFees: '17.25',
    totalDebited: '12,517.25',
    boxes: {
      amount: box(100, 100),
      reference: box(140, 100),
      currency: null,
      senderName: null,
      senderAccount: null,
      beneficiaryName: null,
      beneficiaryAccount: null,
      beneficiaryIban: null,
      narration: null,
      totalFees: null,
      totalDebited: null,
      valueDate: null,
    },
  };
}

const score = (prediction: ExtractionOutput) =>
  scoreDocument({
    documentId: 'doc-test',
    truth,
    expectedBoxes,
    prediction,
    normaliser: LOCALE_NORMALISER,
  });

describe('the expected value for each field', () => {
  it('renders money to a plain decimal, parsed through the same path as the prediction', () => {
    // A bug in parseMinor then fails loudly on ground truth rather than
    // silently scoring every prediction wrong.
    expect(expectedScalar(truth, 'amount')).toBe('12500.00');
    expect(expectedScalar(truth, 'totalDebited')).toBe('12517.25');
  });

  it('passes through a null for a field the document does not print', () => {
    expect(expectedScalar({ ...truth, narration: null }, 'narration')).toBeNull();
    expect(expectedScalar({ ...truth, totalFeesMinor: null }, 'totalFees')).toBeNull();
  });
});

describe('a perfect extraction', () => {
  const result = score(perfectPrediction());

  it('scores one', () => {
    expect(result.weighted).toBe(1);
    expect(result.unweighted).toBe(1);
  });

  it('has no errors of any class', () => {
    expect(result.verdictCounts.wrong).toBe(0);
    expect(result.verdictCounts.fabricated).toBe(0);
    expect(result.verdictCounts.omitted).toBe(0);
    expect(result.verdictCounts.plausible_substitution).toBe(0);
  });

  it('accepts a grouped IBAN and a grouped amount, which is how they are printed', () => {
    expect(result.outcomes.find((o) => o.key === 'beneficiaryIban')?.verdict).toBe('correct');
    expect(result.outcomes.find((o) => o.key === 'amount')?.verdict).toBe('correct');
  });
});

describe('the weighting is real', () => {
  it('costs more to miss the amount than the sender account', () => {
    const missAmount = score({ ...perfectPrediction(), amount: null });
    const missSenderAccount = score({ ...perfectPrediction(), senderAccount: null });
    expect(missAmount.weighted).toBeLessThan(missSenderAccount.weighted);
  });

  it('removes exactly the declared weight share of the field', () => {
    const missAmount = score({ ...perfectPrediction(), amount: null });
    expect(1 - missAmount.weighted).toBeCloseTo(FIELD_SPEC.amount.weight / TOTAL_FIELD_WEIGHT, 12);
  });

  it('leaves the unweighted figure indifferent between the two', () => {
    const missAmount = score({ ...perfectPrediction(), amount: null });
    const missSenderAccount = score({ ...perfectPrediction(), senderAccount: null });
    expect(missAmount.unweighted).toBeCloseTo(missSenderAccount.unweighted, 12);
  });
});

describe('a correctly-predicted null is correct and stays in the denominator', () => {
  const absent: Omit<GroundTruthReceipt, 'boxes'> = { ...truth, narration: null };

  it('scores a null answer on an absent field as correct', () => {
    const result = scoreDocument({
      documentId: 'doc-test',
      truth: absent,
      expectedBoxes,
      prediction: { ...perfectPrediction(), narration: null },
      normaliser: LOCALE_NORMALISER,
    });
    expect(result.weighted).toBe(1);
  });

  it('does not let answering null to everything score well', () => {
    // If absent-and-correctly-absent fields were dropped from the
    // denominator, this would score far higher than it does.
    const allNull: ExtractionOutput = {
      ...perfectPrediction(),
      reference: null,
      valueDate: null,
      currency: null,
      senderName: null,
      senderAccount: null,
      beneficiaryName: null,
      beneficiaryAccount: null,
      beneficiaryIban: null,
      narration: null,
      amount: null,
      fees: [],
      totalFees: null,
      totalDebited: null,
    };
    const result = score(allNull);
    expect(result.weighted).toBe(0);
    expect(result.verdictCounts.omitted).toBeGreaterThan(10);
  });
});

describe('aggregation', () => {
  it('averages over documents, not over field comparisons', () => {
    // A document with more printed optional fields must not count for more.
    const a = score(perfectPrediction());
    const b = score({ ...perfectPrediction(), amount: null });
    const metrics = aggregate([a, b]);
    expect(metrics.fieldAccuracy).toBeCloseTo((a.weighted + b.weighted) / 2, 12);
    expect(metrics.n).toBe(2);
  });

  it('counts fabrications only against fields that can legitimately be absent', () => {
    const absent: Omit<GroundTruthReceipt, 'boxes'> = { ...truth, narration: null };
    const fabricating = scoreDocument({
      documentId: 'doc-test',
      truth: absent,
      expectedBoxes,
      prediction: { ...perfectPrediction(), narration: 'Invented purpose' },
      normaliser: LOCALE_NORMALISER,
    });
    const metrics = aggregate([fabricating]);
    expect(metrics.hallucinationRate).toBeGreaterThan(0);
  });

  it('reports omissions against present ground truth only', () => {
    const metrics = aggregate([score({ ...perfectPrediction(), amount: null })]);
    expect(metrics.omissionRate).toBeGreaterThan(0);
    expect(metrics.hallucinationRate).toBe(0);
  });

  it('separates plausible substitutions from ordinary wrong answers', () => {
    const plausible = aggregate([score({ ...perfectPrediction(), amount: '12,500.09' })]);
    const implausible = aggregate([score({ ...perfectPrediction(), amount: '1.00' })]);
    expect(plausible.plausibleSubstitutionRate).toBeGreaterThan(0);
    expect(implausible.plausibleSubstitutionRate).toBe(0);
    // Both are equally wrong for accuracy; they differ only in how they fail.
    expect(plausible.fieldAccuracy).toBeCloseTo(implausible.fieldAccuracy, 12);
  });

  it('returns zeroed metrics for an empty run rather than NaN', () => {
    const metrics = aggregate([]);
    expect(metrics.n).toBe(0);
    expect(Number.isNaN(metrics.fieldAccuracy)).toBe(false);
  });
});

describe('per-field accuracy', () => {
  it('reports every field, including ones that never appeared', () => {
    const table = perFieldAccuracy([score(perfectPrediction())]);
    expect(Object.keys(table)).toHaveLength(13);
    expect(table.amount.accuracy).toBe(1);
    expect(table.amount.n).toBe(1);
  });
});
