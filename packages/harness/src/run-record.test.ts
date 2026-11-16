import { describe, expect, it } from 'vitest';
import {
  classifyFinish,
  missingProvenanceFields,
  PARSEABLE_OUTCOMES,
  REQUIRED_PROVENANCE_FIELDS,
  type RunProvenance,
} from './run-record.ts';
import { hashValue, shortHash } from './hash.ts';

describe('finish reasons are classified, not lumped', () => {
  it('separates truncation from a parse failure', () => {
    // maxOutputTokens is shared between thinking and output, so hitting it
    // mid-reasoning returns empty output that looks exactly like unparseable
    // JSON. Folding the two together would corrupt parse-failure rate, which
    // is the one metric v1 drives to zero by construction.
    expect(classifyFinish('MAX_TOKENS', false)).toBe('truncated');
    expect(classifyFinish('MAX_TOKENS', true)).toBe('truncated');
  });

  it('treats STOP as necessary but not sufficient', () => {
    // finishReason STOP with an empty parts array and zero output tokens is a
    // reproduced provider behaviour. Success and empty are not mutually
    // exclusive.
    expect(classifyFinish('STOP', true)).toBe('ok');
    expect(classifyFinish('STOP', false)).toBe('empty');
  });

  it('treats an absent finish reason as unresolved, never as success', () => {
    expect(classifyFinish(undefined, true)).toBe('other');
    expect(classifyFinish('', true)).toBe('other');
  });

  it('keeps continuation distinct from truncation', () => {
    expect(classifyFinish('CONTINUATION', true)).toBe('continuation');
  });

  it('groups refusals but keeps a language refusal separate', () => {
    for (const reason of ['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION']) {
      expect(classifyFinish(reason, false)).toBe('refused');
    }
    // A refusal on non-English content is its own measurable class, and this
    // corpus is half Arabic.
    expect(classifyFinish('LANGUAGE', false)).toBe('language_refusal');
  });

  it('keeps a malformed response distinct from both empty and refused', () => {
    expect(classifyFinish('MALFORMED_RESPONSE', false)).toBe('malformed');
    expect(classifyFinish('MALFORMED_FUNCTION_CALL', false)).toBe('malformed');
  });

  it('falls through to other on a finish reason the SDK added after this code', () => {
    // The SDK gained finish-reason members as recently as 3.3.0, so an
    // unrecognised value must not crash and must not be read as success.
    expect(classifyFinish('SOME_FUTURE_REASON', true)).toBe('other');
  });

  it('counts only genuinely parseable outcomes as parseable', () => {
    expect(PARSEABLE_OUTCOMES).toEqual(['ok', 'continuation']);
    expect(PARSEABLE_OUTCOMES).not.toContain('truncated');
    expect(PARSEABLE_OUTCOMES).not.toContain('empty');
  });
});

describe('provenance', () => {
  const complete: RunProvenance = {
    version: 'v0',
    startedAt: '2026-11-16T18:00:00.000Z',
    profileHash: 'a'.repeat(64),
    corpusHash: 'b'.repeat(64),
    promptHash: 'c'.repeat(64),
    schemaHash: null,
    n: 200,
    repeats: 1,
    concurrency: 4,
    priceAsOf: '2026-11-16',
    priceEffectiveFrom: '2026-11-16',
    models: ['gemini-4-hydrogen'],
    thinkingLevel: 'LOW',
    mediaResolution: 'MEDIA_RESOLUTION_HIGH',
    seed: 20_261_116,
    spendCeilingUsd: 5,
    nodeVersion: 'v26.13.0',
    sdkVersion: '3.3.0',
    icuVersion: '78.3',
  };

  it('accepts a complete header', () => {
    expect(missingProvenanceFields(complete)).toEqual([]);
  });

  it('allows a null schema hash, for the version that sends no schema', () => {
    // v0 is a plain-text prompt with no schema at all, so a required
    // schemaHash would make the baseline row unpublishable.
    expect(REQUIRED_PROVENANCE_FIELDS).not.toContain('schemaHash');
    expect(missingProvenanceFields({ ...complete, schemaHash: null })).toEqual([]);
  });

  it('names every missing field, so a partial header fails loudly', () => {
    const { profileHash: _p, concurrency: _c, ...partial } = complete;
    expect(missingProvenanceFields(partial).sort()).toEqual(['concurrency', 'profileHash']);
  });

  it('requires concurrency, because latency without it is not interpretable', () => {
    expect(REQUIRED_PROVENANCE_FIELDS).toContain('concurrency');
  });

  it('requires the price as-of date alongside the row actually used', () => {
    expect(REQUIRED_PROVENANCE_FIELDS).toContain('priceAsOf');
    expect(REQUIRED_PROVENANCE_FIELDS).toContain('priceEffectiveFrom');
  });

  it('requires the ICU version, because the Hijri calendar comes from it', () => {
    expect(REQUIRED_PROVENANCE_FIELDS).toContain('icuVersion');
  });
});

describe('hashing', () => {
  it('is insensitive to key order', () => {
    expect(hashValue({ a: 1, b: 2 })).toBe(hashValue({ b: 2, a: 1 }));
  });

  it('is sensitive to array order', () => {
    expect(hashValue(['a', 'b'])).not.toBe(hashValue(['b', 'a']));
  });

  it('shortens to 16 hex characters for display', () => {
    expect(shortHash(hashValue({ a: 1 }))).toHaveLength(16);
  });
});
