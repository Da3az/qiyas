import { describe, expect, it } from 'vitest';
import { deriveSeed, Prng } from './prng.ts';

/**
 * The stream is pinned.
 *
 * These are not golden values for their own sake: the corpus is a committed
 * artifact whose every record derives from this sequence, so a change to the
 * algorithm silently rewrites 200 documents and every number measured against
 * them. Implementing xoshiro128** here rather than depending on a package is
 * what makes pinning possible at all — a library is free to improve its
 * distribution in a minor release.
 */
describe('the generator stream is pinned', () => {
  it('produces the recorded sequence from seed 1', () => {
    const rng = new Prng(1);
    const got = Array.from({ length: 8 }, () => rng.nextUint32());
    expect(got).toEqual([
      393_288_148, 2_174_103_013, 3_814_759_091, 2_092_745_082, 1_865_176_206, 2_179_171_167,
      3_207_394_750, 2_858_353_069,
    ]);
  });

  it('produces the recorded sequence from the corpus seed', () => {
    const rng = new Prng(20_261_116);
    const got = Array.from({ length: 4 }, () => rng.nextUint32());
    expect(got).toEqual([3_065_815_760, 521_915_313, 3_084_435_332, 52_166_465]);
  });

  it('derives the recorded per-document seeds', () => {
    expect([0, 1, 2, 3].map((i) => deriveSeed(20_261_116, i))).toEqual([
      2_158_861_583, 1_960_921_660, 36_472_887, 3_333_509_252,
    ]);
  });

  it('is reproducible from a seed', () => {
    const a = Array.from({ length: 50 }, (_, i) => new Prng(42 + i).nextUint32());
    const b = Array.from({ length: 50 }, (_, i) => new Prng(42 + i).nextUint32());
    expect(a).toEqual(b);
  });
});

describe('seed derivation decorrelates adjacent documents', () => {
  it('does not produce adjacent seeds for adjacent indices', () => {
    // With a bare `seed + index` the expander's first output differs by a
    // constant and consecutive documents come out visibly similar, which
    // would quietly correlate difficulty with document order.
    const seeds = Array.from({ length: 16 }, (_, i) => deriveSeed(20_261_116, i));
    for (let i = 1; i < seeds.length; i += 1) {
      const a = seeds[i - 1] ?? 0;
      const b = seeds[i] ?? 0;
      expect(Math.abs(a - b)).toBeGreaterThan(1_000);
    }
    expect(new Set(seeds).size).toBe(seeds.length);
  });

  it('gives different streams for different corpus seeds', () => {
    expect(deriveSeed(1, 0)).not.toBe(deriveSeed(2, 0));
  });
});

describe('distribution', () => {
  it('is uniform over a range that does not divide 2**32', () => {
    // Rejection sampling rather than a modulo. A modulo biases the low end
    // whenever the range does not divide the generator's period, and a biased
    // digit distribution is exactly the kind of artifact that would surface as
    // a template-specific accuracy difference.
    const rng = new Prng(7);
    const draws = 300_000;
    const tally = [0, 0, 0];
    for (let i = 0; i < draws; i += 1) {
      const v = rng.intBetween(0, 2);
      tally[v] = (tally[v] ?? 0) + 1;
    }
    for (const count of tally) {
      expect(count / draws).toBeGreaterThan(0.325);
      expect(count / draws).toBeLessThan(0.341);
    }
  });

  it('has a mean near one half in [0, 1)', () => {
    const rng = new Prng(9);
    let total = 0;
    const draws = 200_000;
    for (let i = 0; i < draws; i += 1) total += rng.next();
    expect(total / draws).toBeGreaterThan(0.495);
    expect(total / draws).toBeLessThan(0.505);
  });

  it('never returns 1', () => {
    const rng = new Prng(11);
    for (let i = 0; i < 10_000; i += 1) {
      const v = rng.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('respects declared weights', () => {
    const rng = new Prng(13);
    const weights = { a: 0.7, b: 0.2, c: 0.1 };
    const tally = { a: 0, b: 0, c: 0 };
    const draws = 100_000;
    for (let i = 0; i < draws; i += 1) tally[rng.pickWeighted(weights)] += 1;
    expect(tally.a / draws).toBeCloseTo(0.7, 2);
    expect(tally.b / draws).toBeCloseTo(0.2, 2);
    expect(tally.c / draws).toBeCloseTo(0.1, 2);
  });
});

describe('guards', () => {
  it('rejects an empty range rather than returning a silent zero', () => {
    const rng = new Prng(1);
    expect(() => rng.intBetween(5, 4)).toThrow(RangeError);
    expect(() => rng.intBetween(0.5, 2)).toThrow(TypeError);
    expect(() => rng.pick([])).toThrow(RangeError);
    expect(() => rng.pickWeighted({ a: 0 })).toThrow(RangeError);
    expect(() => rng.pickWeighted({ a: -1, b: 2 })).toThrow(RangeError);
    expect(() => rng.bool(1.5)).toThrow(RangeError);
  });

  it('shuffles without losing or duplicating elements', () => {
    const rng = new Prng(17);
    const input = Array.from({ length: 50 }, (_, i) => i);
    const out = rng.shuffled(input);
    expect(out).toHaveLength(input.length);
    expect([...out].sort((a, b) => a - b)).toEqual(input);
    expect(out).not.toEqual(input);
    // The input is not mutated.
    expect(input[0]).toBe(0);
  });
});
