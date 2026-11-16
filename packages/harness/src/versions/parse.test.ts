import { describe, expect, it } from 'vitest';
import { CANARY_FIELD, CANARY_VALUES } from '@qiyas/schema';
import { parseNaive, parseValidated } from './parse.ts';

const complete = {
  reference: 'TRX1',
  valueDate: '2026-03-14',
  currency: 'SAR',
  senderName: 'A',
  senderAccount: null,
  beneficiaryName: 'B',
  beneficiaryAccount: null,
  beneficiaryIban: 'SA0380000000608010167519',
  narration: null,
  amount: '100.00',
  fees: [{ label: 'Transfer Fee', amount: '15.00' }],
  totalFees: null,
  totalDebited: '115.00',
  boxes: {
    reference: [1, 2, 3, 4],
    valueDate: null,
    currency: null,
    senderName: null,
    senderAccount: null,
    beneficiaryName: null,
    beneficiaryAccount: null,
    beneficiaryIban: null,
    narration: null,
    amount: null,
    totalFees: null,
    totalDebited: null,
  },
};

describe('the naive parse is what a quickstart does', () => {
  it('reads a plain JSON object', () => {
    const result = parseNaive(JSON.stringify(complete));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.output.amount).toBe('100.00');
  });

  it('strips a code fence, which is the fair choice rather than a straw man', () => {
    // A competent developer hits a fenced response on their second manual
    // test and adds exactly this line. Leaving it out would manufacture a
    // parse-failure rate no real quickstart has, and the v0 row is only worth
    // having if it is the version someone would actually ship.
    const fenced = '```json\n' + JSON.stringify(complete) + '\n```';
    expect(parseNaive(fenced).ok).toBe(true);
  });

  it('fails on text that is not JSON', () => {
    const result = parseNaive('I could not read this document.');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('not-json');
  });

  it('fails on a JSON array rather than coercing it', () => {
    const result = parseNaive('[1,2,3]');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('not-an-object');
  });

  it('does not validate: a missing key simply becomes null', () => {
    // This is the point of the row. No schema, no validation, no coercion.
    const result = parseNaive('{"amount":"100.00"}');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output.amount).toBe('100.00');
      expect(result.output.reference).toBeNull();
      expect(result.output.fees).toEqual([]);
    }
  });

  it('does not invent a canary, because no schema was sent', () => {
    const result = parseNaive(JSON.stringify(complete));
    if (result.ok) expect(result.canary).toBeNull();
  });

  it('tolerates a numeric fee amount, which an unconstrained model may emit', () => {
    const result = parseNaive('{"fees":[{"label":"VAT","amount":15}]}');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.output.fees[0]?.amount).toBe('15');
  });

  it('drops a malformed box rather than throwing', () => {
    const result = parseNaive('{"boxes":{"amount":[1,2,3],"reference":"nope"}}');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output.boxes.amount).toBeNull();
      expect(result.output.boxes.reference).toBeNull();
    }
  });
});

describe('the validated parse checks the full schema every time', () => {
  it('accepts a complete object', () => {
    expect(parseValidated(JSON.stringify(complete)).ok).toBe(true);
  });

  it('rejects an object missing a required key', () => {
    // Structured output is a format guarantee, never a semantic one:
    // `required` is advisory, and keywords are stripped during request
    // normalisation. So the response is validated here regardless.
    const { amount: _amount, ...withoutAmount } = complete;
    const result = parseValidated(JSON.stringify(withoutAmount));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('schema-invalid');
      expect(result.detail).toContain('amount');
    }
  });

  it('rejects a box outside the declared range', () => {
    const result = parseValidated(
      JSON.stringify({ ...complete, boxes: { ...complete.boxes, reference: [1, 2, 3, 5000] } }),
    );
    expect(result.ok).toBe(false);
  });

  it('reads the canary and removes it before validation', () => {
    // It is a diagnostic about the request, not part of the extraction, and
    // the schema is strict — so leaving it in would fail validation on every
    // constrained call.
    const withCanary = { ...complete, [CANARY_FIELD]: CANARY_VALUES[0] };
    const result = parseValidated(JSON.stringify(withCanary));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.canary).toBe(CANARY_VALUES[0]);
      expect(CANARY_FIELD in result.output).toBe(false);
    }
  });

  it('reports a null canary when the value is not one of the two tokens', () => {
    // Anything other than one of the canary values means the grammar was not
    // applied to this call, and the run must record that rather than publish
    // accuracy figures from an unconstrained generation.
    const result = parseValidated(
      JSON.stringify({ ...complete, [CANARY_FIELD]: 'something else' }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.canary).toBeNull();
  });

  it('reports a null canary when the field is absent entirely', () => {
    const result = parseValidated(JSON.stringify(complete));
    if (result.ok) expect(result.canary).toBeNull();
  });

  it('does not strip a code fence, because a constrained response has none', () => {
    // If a fenced response ever arrives on a constrained call, that is a
    // signal worth seeing, not something to paper over.
    expect(parseValidated('```json\n{}\n```').ok).toBe(false);
  });
});
