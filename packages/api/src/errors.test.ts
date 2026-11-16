import { describe, expect, it } from 'vitest';
import { extractionError, FAILURE_CODES, isRetryable, type ExtractionFailure } from './errors.ts';

/**
 * A model-API failure is an expected condition, not a 500.
 *
 * These tests exist because the easy thing — one `INTERNAL_SERVER_ERROR` for
 * everything — loses exactly the information that decides what a caller should
 * do next.
 */

const ALL: ExtractionFailure[] = [
  'timeout',
  'rate_limited',
  'spend_capped',
  'refused',
  'language_refusal',
  'truncated',
  'parse_failure',
  'schema_rejected',
  'transport_error',
  'other',
];

describe('every failure has a typed shape', () => {
  it('covers each class', () => {
    expect(Object.keys(FAILURE_CODES).sort()).toEqual([...ALL].sort());
  });

  it('never answers a predictable failure with a bare 500', () => {
    const generic = ALL.filter((f) => FAILURE_CODES[f].code === 'INTERNAL_SERVER_ERROR');
    // Only two deserve it: an unclassified failure, and a schema rejection,
    // which is genuinely our configuration being wrong.
    expect(generic.sort()).toEqual(['other', 'schema_rejected']);
  });

  it('says whether the same request might succeed later', () => {
    expect(isRetryable('timeout')).toBe(true);
    expect(isRetryable('rate_limited')).toBe(true);
    expect(isRetryable('transport_error')).toBe(true);
    expect(isRetryable('refused')).toBe(false);
    expect(isRetryable('spend_capped')).toBe(false);
    expect(isRetryable('schema_rejected')).toBe(false);
  });
});

describe('the distinctions that would otherwise be lost', () => {
  it('keeps a language refusal separate from a safety refusal', () => {
    // On a workload that is half Arabic this is a plausible and measurable
    // class, and a caller who sees it should be told the language was the
    // problem rather than guessing their document was objectionable.
    expect(extractionError('language_refusal').message).toContain('language');
    expect(extractionError('language_refusal').message).toContain('not a safety block');
  });

  it('says a truncation is a budget outcome, not a malformed answer', () => {
    expect(extractionError('truncated').message).toContain('budget outcome');
    expect(extractionError('truncated').message).not.toContain('invalid JSON');
  });

  it('says a timeout does not stop the billing', () => {
    // The abort is client-side: it stops us reading the response, it does not
    // cancel generation. A caller retrying needs to know that.
    expect(extractionError('timeout').message).toContain('client-side');
    expect(extractionError('timeout').message).toContain('billed');
  });

  it('says a rate limit may not be a quota problem', () => {
    // Throughput limits, a rolling spend cap and a provider-wide incident all
    // surface as 429 and the payload does not reliably distinguish them.
    expect(extractionError('rate_limited').message).toContain('spend cap');
  });

  it('says a schema rejection will not be fixed by retrying', () => {
    expect(extractionError('schema_rejected').message).toContain('retrying will not help');
    expect(isRetryable('schema_rejected')).toBe(false);
  });

  it('carries the failure class and retryability on the cause', () => {
    const error = extractionError('rate_limited');
    expect(error.cause).toMatchObject({ failure: 'rate_limited', retryable: true });
  });

  it('appends a detail when one is supplied', () => {
    expect(extractionError('other', 'job 123 vanished').message).toContain('job 123 vanished');
  });
});
