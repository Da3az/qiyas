import { describe, expect, it } from 'vitest';
import {
  LOCALE_NORMALISER,
  NAIVE_NORMALISER,
  type ExtractionOutput,
  type GroundTruthFeeLine,
} from '@qiyas/schema';
import { compareFees, compareScalarField } from './compare.ts';

const locale = LOCALE_NORMALISER;
const naive = NAIVE_NORMALISER;

describe('the five verdicts', () => {
  it('scores a match correct', () => {
    const outcome = compareScalarField('reference', 'TRX1234ABC', 'TRX1234ABC', locale, 'SAR');
    expect(outcome.verdict).toBe('correct');
    expect(outcome.score).toBe(1);
  });

  it('scores a correctly-predicted null correct, and keeps it in the denominator', () => {
    // Dropping absent-and-correctly-absent fields would reward a model for
    // answering null to everything, because it shrinks the denominator rather
    // than earning a point.
    const outcome = compareScalarField('narration', null, null, locale, 'SAR');
    expect(outcome.verdict).toBe('correct');
    expect(outcome.score).toBe(1);
  });

  it('scores a value where the source has none as fabricated', () => {
    const outcome = compareScalarField('narration', null, 'Payment for services', locale, 'SAR');
    expect(outcome.verdict).toBe('fabricated');
  });

  it('does not call a wrong answer on an always-printed field a fabrication', () => {
    // Counting it as one would fill the hallucination column with ordinary
    // misreads. `amount` is printed on every document, so this path only
    // arises from a corrupt record, and it must still not read as a
    // hallucination.
    const outcome = compareScalarField('amount', null, '100.00', locale, 'SAR');
    expect(outcome.verdict).toBe('wrong');
  });

  it('scores a null against present ground truth as omitted', () => {
    const outcome = compareScalarField('amount', '1250.00', null, locale, 'SAR');
    expect(outcome.verdict).toBe('omitted');
  });
});

describe('plausible substitution — the error that survives review', () => {
  it('flags a single wrong digit in an amount', () => {
    // 1250.00 read as 1250.09: the same shape, entirely ordinary-looking, and
    // invisible without the source page.
    const outcome = compareScalarField('amount', '1250.00', '1250.09', locale, 'SAR');
    expect(outcome.verdict).toBe('plausible_substitution');
  });

  it('flags a transposition of two adjacent digits', () => {
    const outcome = compareScalarField('amount', '1250.00', '2150.00', locale, 'SAR');
    expect(outcome.verdict).toBe('plausible_substitution');
  });

  it('does not flag an answer of obviously the wrong magnitude', () => {
    const outcome = compareScalarField('amount', '1250.00', '12.50', locale, 'SAR');
    expect(outcome.verdict).toBe('wrong');
  });

  it('flags a wrong IBAN whose checksum passes', () => {
    // The worst case: it survives every check short of comparing it with the
    // source, which is the strongest argument for the arithmetic cross-checks.
    const outcome = compareScalarField(
      'beneficiaryIban',
      'SA0380000000608010167519',
      'AE070331234567890123456',
      locale,
      'SAR',
    );
    expect(outcome.verdict).toBe('plausible_substitution');
  });

  it('does not flag a wrong IBAN whose checksum fails', () => {
    const outcome = compareScalarField(
      'beneficiaryIban',
      'SA0380000000608010167519',
      'SA0480000000608010167519',
      locale,
      'SAR',
    );
    expect(outcome.verdict).toBe('wrong');
  });

  it('flags a wrong date that is nonetheless a real date', () => {
    const outcome = compareScalarField('valueDate', '2026-03-14', '2026-03-04', locale, 'SAR');
    expect(outcome.verdict).toBe('plausible_substitution');
  });

  it('flags a name that reads as the right person but is under threshold', () => {
    const outcome = compareScalarField(
      'beneficiaryName',
      'Abdulrahman Al-Qahtani',
      'Abdulrahman Al-Qahta',
      locale,
      'SAR',
    );
    expect(outcome.verdict).toBe('plausible_substitution');
  });
});

describe('normalisation belongs to the version, not the scorer', () => {
  const arabicAmount = '١٢٥٠٫٠٠';

  it('fails under the naive chain and passes under the locale chain', () => {
    // This difference, and only this difference, is what v2 buys. If the
    // scorer normalised, both rows would score the same and the intervention
    // would be unmeasurable.
    const underNaive = compareScalarField('amount', '1250.00', arabicAmount, naive, 'SAR');
    const underLocale = compareScalarField('amount', '1250.00', arabicAmount, locale, 'SAR');
    expect(underNaive.verdict).toBe('wrong');
    expect(underNaive.unparseable).toBe(true);
    expect(underLocale.verdict).toBe('correct');
  });

  it('records unparseable separately from the verdict', () => {
    // `unparseable` diagnoses the chain, not the model: the same string is
    // unreadable under one and clean under the other.
    const outcome = compareScalarField('amount', '1250.00', 'not a number', locale, 'SAR');
    expect(outcome.verdict).toBe('wrong');
    expect(outcome.unparseable).toBe(true);
  });

  it('reads a Hijri date only under the locale chain', () => {
    const printed = '25 رمضان 1447 هـ';
    expect(compareScalarField('valueDate', '2026-03-14', printed, naive, 'SAR').verdict).toBe(
      'wrong',
    );
    expect(compareScalarField('valueDate', '2026-03-14', printed, locale, 'SAR').verdict).toBe(
      'correct',
    );
  });

  it('resolves a written currency name to its code', () => {
    expect(compareScalarField('currency', 'SAR', 'ريال سعودي', locale, 'SAR').verdict).toBe(
      'correct',
    );
  });
});

describe('fees align by label, never by index', () => {
  const truth: GroundTruthFeeLine[] = [
    { label: 'transfer_fee', amountMinor: 1_500 },
    { label: 'swift_fee', amountMinor: 2_500 },
    { label: 'vat', amountMinor: 600 },
  ];

  const predicted = (lines: Array<[string, string]>): ExtractionOutput['fees'] =>
    lines.map(([label, amount]) => ({ label, amount }));

  it('scores a correct response in document order', () => {
    const result = compareFees(
      truth,
      predicted([
        ['Transfer Fee', '15.00'],
        ['SWIFT Fee', '25.00'],
        ['VAT', '6.00'],
      ]),
      locale,
      'SAR',
    );
    expect(result.outcome.score).toBe(1);
  });

  it('scores the same response reordered identically', () => {
    // Index-wise comparison would score this zero, producing a large and
    // entirely artificial accuracy difference between templates that happen
    // to print fees in different orders.
    const result = compareFees(
      truth,
      predicted([
        ['VAT', '6.00'],
        ['Transfer Fee', '15.00'],
        ['SWIFT Fee', '25.00'],
      ]),
      locale,
      'SAR',
    );
    expect(result.outcome.score).toBe(1);
  });

  it('aligns Arabic printed labels through the lexicon', () => {
    const result = compareFees(
      truth,
      predicted([
        ['رسوم التحويل', '١٥٫٠٠'],
        ['رسوم سويفت', '٢٥٫٠٠'],
        ['ضريبة القيمة المضافة', '٦٫٠٠'],
      ]),
      locale,
      'SAR',
    );
    expect(result.outcome.score).toBe(1);
  });

  it('counts a missing line as omitted and penalises it', () => {
    const result = compareFees(
      truth,
      predicted([
        ['Transfer Fee', '15.00'],
        ['VAT', '6.00'],
      ]),
      locale,
      'SAR',
    );
    expect(result.outcome.score).toBeCloseTo(2 / 3, 9);
    expect(result.lines.find((l) => l.label === 'swift_fee')?.verdict).toBe('omitted');
  });

  it('counts an invented line as fabricated, penalised the same as an omission', () => {
    // An invented SWIFT fee is as wrong as a missed one, so both reduce the
    // score through the same union denominator.
    const result = compareFees(
      [{ label: 'transfer_fee', amountMinor: 1_500 }],
      predicted([
        ['Transfer Fee', '15.00'],
        ['SWIFT Fee', '25.00'],
      ]),
      locale,
      'SAR',
    );
    expect(result.outcome.score).toBeCloseTo(1 / 2, 9);
    expect(result.lines.find((l) => l.label === 'swift_fee')?.verdict).toBe('fabricated');
  });

  it('counts a label it cannot identify as a line ground truth does not have', () => {
    // A fee line nobody can identify is not evidence the amount was read
    // correctly, so it must not be silently discarded.
    const result = compareFees(
      [{ label: 'transfer_fee', amountMinor: 1_500 }],
      predicted([
        ['Transfer Fee', '15.00'],
        ['Mystery surcharge', '9.99'],
      ]),
      locale,
      'SAR',
    );
    expect(result.outcome.score).toBeCloseTo(1 / 2, 9);
    expect(result.lines.some((l) => l.label.startsWith('unidentified:'))).toBe(true);
  });

  it('flags a single wrong digit in a fee as a plausible substitution', () => {
    const result = compareFees(
      [{ label: 'transfer_fee', amountMinor: 1_500 }],
      predicted([['Transfer Fee', '15.09']]),
      locale,
      'SAR',
    );
    expect(result.lines[0]?.verdict).toBe('plausible_substitution');
  });

  it('scores an empty prediction against empty ground truth as perfect', () => {
    expect(compareFees([], [], locale, 'SAR').outcome.score).toBe(1);
  });
});
