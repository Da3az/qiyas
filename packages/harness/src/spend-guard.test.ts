import { describe, expect, it } from 'vitest';
import { SpendCeilingExceededError, SpendGuard } from './spend-guard.ts';

const cost = (totalUsd: number) => ({
  inputUsd: totalUsd,
  cachedInputUsd: 0,
  outputUsd: 0,
  totalUsd,
  priceEffectiveFrom: '2026-11-16',
});

describe('spend guard', () => {
  it('accumulates and reports headroom', () => {
    const g = new SpendGuard(1);
    g.add(cost(0.25));
    const snap = g.add(cost(0.25));
    expect(snap.spentUsd).toBeCloseTo(0.5, 12);
    expect(snap.remainingUsd).toBeCloseTo(0.5, 12);
    expect(snap.calls).toBe(2);
    expect(snap.fractionUsed).toBeCloseTo(0.5, 12);
  });

  it('aborts rather than warning when the ceiling is crossed', () => {
    // A ceiling that logs and continues is not a ceiling.
    const g = new SpendGuard(0.5);
    g.add(cost(0.4));
    expect(() => g.add(cost(0.2))).toThrow(SpendCeilingExceededError);
  });

  it('names the spend, the ceiling and the call count in the error', () => {
    const g = new SpendGuard(0.1);
    try {
      g.add(cost(0.5));
      expect.unreachable('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(SpendCeilingExceededError);
      const err = e as SpendCeilingExceededError;
      expect(err.spentUsd).toBeCloseTo(0.5, 12);
      expect(err.ceilingUsd).toBe(0.1);
      expect(err.calls).toBe(1);
      expect(err.message).toContain('QIYAS_SPEND_CEILING_USD');
    }
  });

  it('exceeds by at most one call, because cost is only knowable after the response', () => {
    const g = new SpendGuard(1);
    for (let i = 0; i < 9; i += 1) g.add(cost(0.1));
    expect(g.snapshot().spentUsd).toBeCloseTo(0.9, 12);
    // The overshoot is bounded by the single call that crossed the line.
    expect(() => g.add(cost(0.5))).toThrow(SpendCeilingExceededError);
  });

  it('lets a sweep stop cleanly at the boundary instead of throwing mid-batch', () => {
    const g = new SpendGuard(1);
    g.add(cost(0.95));
    expect(g.hasHeadroomFor(0.1)).toBe(false);
    expect(g.hasHeadroomFor(0.01)).toBe(true);
  });

  it('refuses a non-positive ceiling', () => {
    expect(() => new SpendGuard(0)).toThrow(RangeError);
    expect(() => new SpendGuard(-1)).toThrow(RangeError);
  });
});
