import { describe, expect, it } from 'vitest';
import {
  chainFor,
  FIELD_KEYS,
  FIELD_SPEC,
  FIELD_SPECS,
  HALLUCINATION_ELIGIBLE_FIELDS,
  LOCALE_NORMALISER,
  NAIVE_NORMALISER,
  TOTAL_FIELD_WEIGHT,
} from './field-spec.ts';
import { STEP_NAMES } from './normalise.ts';
import { BOXABLE_FIELDS, EXTRACTION_FIELD_ORDER } from './receipt.ts';

describe('registry completeness', () => {
  it('has a spec for every field key and no extras', () => {
    expect(Object.keys(FIELD_SPEC).sort()).toEqual([...FIELD_KEYS].sort());
    expect(FIELD_SPECS).toHaveLength(FIELD_KEYS.length);
  });

  it('keys each spec to itself, so a copy-paste cannot point a spec at the wrong field', () => {
    for (const key of FIELD_KEYS) expect(FIELD_SPEC[key].key).toBe(key);
  });

  it('covers every field the extraction schema asks for', () => {
    const scalars = EXTRACTION_FIELD_ORDER.filter((f) => f !== 'boxes');
    expect([...scalars].sort()).toEqual([...FIELD_KEYS].sort());
  });

  it('scores a box for every boxable field', () => {
    for (const field of BOXABLE_FIELDS) {
      // `fees` carries its boxes per line, so it is the one field key without a
      // single page box; every boxable field must still have a spec to read a
      // threshold from.
      const key = field === 'currency' ? 'currency' : field;
      expect(FIELD_KEYS).toContain(key);
      expect(FIELD_SPEC[key].bboxIouThreshold).toBeGreaterThan(0);
    }
  });
});

describe('accuracy is defined, not implied', () => {
  it('weights every field positively and sums to the published denominator', () => {
    for (const spec of FIELD_SPECS) expect(spec.weight).toBeGreaterThan(0);
    expect(TOTAL_FIELD_WEIGHT).toBe(FIELD_SPECS.reduce((s, f) => s + f.weight, 0));
    expect(TOTAL_FIELD_WEIGHT).toBe(23);
  });

  it('weights the fields a wrong answer actually costs money on most heavily', () => {
    expect(FIELD_SPEC.amount.weight).toBeGreaterThan(FIELD_SPEC.senderAccount.weight);
    expect(FIELD_SPEC.beneficiaryIban.weight).toBeGreaterThan(FIELD_SPEC.narration.weight);
  });

  it('counts a correctly-predicted null as correct everywhere', () => {
    // The alternative — dropping absent-and-correctly-absent fields from the
    // denominator — would reward a model for answering null to everything,
    // because it shrinks the denominator instead of earning a point.
    for (const spec of FIELD_SPECS) expect(spec.nullCountsAsCorrect).toBe(true);
  });

  it('gives money fields zero tolerance', () => {
    for (const spec of FIELD_SPECS) {
      if (spec.comparator === 'money') expect(spec.tolerance).toBe(0);
    }
  });

  it('allows a tolerance only on human names, which wrap across lines', () => {
    const withTolerance = FIELD_SPECS.filter((s) => s.tolerance > 0).map((s) => s.key);
    expect(withTolerance.sort()).toEqual(['beneficiaryName', 'senderName']);
    for (const key of withTolerance) {
      expect(FIELD_SPEC[key].comparator).toBe('textSimilarity');
    }
  });
});

describe('hallucination eligibility tracks whether the field can be absent', () => {
  it('never marks an always-printed scalar as hallucination-eligible', () => {
    // A non-null wrong answer on a scalar that is always printed is a misread,
    // not a fabrication. Counting it as one would fill the hallucination
    // column with ordinary errors.
    for (const spec of FIELD_SPECS) {
      if (spec.required && spec.arrayAlignmentKey === undefined) {
        expect(spec.hallucinationEligible).toBe(false);
      }
    }
  });

  it('allows an always-printed array to be hallucination-eligible through its members', () => {
    // The fees array is always printed, but a model returning a swift_fee line
    // on a document that has none has fabricated a fee. Eligibility attaches
    // to the elements, not to the array.
    expect(FIELD_SPEC.fees.required).toBe(true);
    expect(FIELD_SPEC.fees.hallucinationEligible).toBe(true);
    expect(FIELD_SPEC.fees.arrayAlignmentKey).toBe('label');
  });

  it('leaves a real fabrication surface', () => {
    expect(HALLUCINATION_ELIGIBLE_FIELDS.length).toBeGreaterThan(0);
    expect(HALLUCINATION_ELIGIBLE_FIELDS).toContain('narration');
    expect(HALLUCINATION_ELIGIBLE_FIELDS).toContain('totalFees');
  });
});

describe('array alignment', () => {
  it('aligns fees by label and nothing else does', () => {
    // Index alignment would score a correct-but-reordered response zero, which
    // would show up as a large accuracy difference between templates that
    // happen to print fees in a different order.
    expect(FIELD_SPEC.fees.arrayAlignmentKey).toBe('label');
    for (const spec of FIELD_SPECS) {
      if (spec.key !== 'fees') expect(spec.arrayAlignmentKey).toBeUndefined();
    }
  });
});

describe('normalisers', () => {
  it('names only steps that exist, so a chain can be hashed and replayed', () => {
    for (const normaliser of [NAIVE_NORMALISER, LOCALE_NORMALISER]) {
      for (const chain of Object.values(normaliser.chains)) {
        for (const step of chain) expect(STEP_NAMES).toContain(step);
      }
    }
  });

  it('resolves a chain for every field under both normalisers', () => {
    for (const spec of FIELD_SPECS) {
      expect(chainFor(NAIVE_NORMALISER, spec).length).toBeGreaterThan(0);
      expect(chainFor(LOCALE_NORMALISER, spec).length).toBeGreaterThan(0);
    }
  });

  it('differs between the naive and locale normalisers for every family', () => {
    // If a family happened to be identical under both, v2 would be a no-op for
    // those fields and the slice table would be misleading about what moved.
    for (const family of ['text', 'numeric', 'identifier', 'date'] as const) {
      expect(NAIVE_NORMALISER.chains[family]).not.toEqual(LOCALE_NORMALISER.chains[family]);
    }
  });
});
