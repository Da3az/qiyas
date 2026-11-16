import { describe, expect, it } from 'vitest';
import type { BoundingBox } from '@qiyas/schema';
import { iou, judgeOrientation, scoreLocalisation, transpose } from './localisation.ts';

const box = (ymin: number, xmin: number, ymax: number, xmax: number): BoundingBox => [
  ymin,
  xmin,
  ymax,
  xmax,
];

describe('intersection over union', () => {
  it('is 1 for identical boxes', () => {
    expect(iou(box(0, 0, 100, 100), box(0, 0, 100, 100))).toBe(1);
  });

  it('is 0 for disjoint boxes', () => {
    expect(iou(box(0, 0, 10, 10), box(50, 50, 60, 60))).toBe(0);
  });

  it('is 0 for boxes that merely touch', () => {
    expect(iou(box(0, 0, 10, 10), box(10, 0, 20, 10))).toBe(0);
  });

  it('computes a known partial overlap', () => {
    // Two 10x10 boxes offset by 5 in both axes: intersection 25, union 175.
    expect(iou(box(0, 0, 10, 10), box(5, 5, 15, 15))).toBeCloseTo(25 / 175, 12);
  });

  it('is symmetric', () => {
    const a = box(10, 20, 40, 90);
    const b = box(15, 25, 50, 80);
    expect(iou(a, b)).toBeCloseTo(iou(b, a), 12);
  });

  it('is 0 for a degenerate box rather than NaN', () => {
    expect(iou(box(10, 10, 10, 20), box(10, 10, 20, 20))).toBe(0);
  });
});

describe('the axis-order check', () => {
  it('swaps the pairs', () => {
    expect(transpose(box(1, 2, 3, 4))).toEqual([2, 1, 4, 3]);
  });

  it('is its own inverse', () => {
    const b = box(10, 20, 30, 40);
    expect(transpose(transpose(b))).toEqual(b);
  });

  it('detects a run whose boxes read better transposed', () => {
    // The 0-1000 range is documented; the axis order is not. If every box
    // scores better under the swap, the assumption is wrong and the run must
    // be flagged rather than published with a mysteriously low localisation
    // figure.
    const expected = { amount: box(100, 400, 140, 600) };
    const transposedPredictions = { amount: box(400, 100, 600, 140) };
    const result = scoreLocalisation(expected, transposedPredictions);
    const verdict = judgeOrientation([result]);
    expect(verdict.conventionLikelyWrong).toBe(true);
    expect(verdict.meanTransposedIou).toBeGreaterThan(verdict.meanIou);
  });

  it('does not flag a run that reads correctly as declared', () => {
    const expected = { amount: box(100, 400, 140, 600) };
    const result = scoreLocalisation(expected, { amount: box(102, 404, 138, 596) });
    expect(judgeOrientation([result]).conventionLikelyWrong).toBe(false);
  });

  it('needs a margin, because a near-square box reads similarly either way', () => {
    const square = { amount: box(100, 100, 200, 200) };
    const result = scoreLocalisation(square, { amount: box(101, 100, 200, 199) });
    expect(judgeOrientation([result]).conventionLikelyWrong).toBe(false);
  });
});

describe('scoring localisation', () => {
  it('counts a hit at or above the field threshold', () => {
    const expected = { amount: box(100, 100, 140, 300) };
    const result = scoreLocalisation(expected, { amount: box(100, 100, 140, 300) });
    expect(result.accuracy).toBe(1);
    expect(result.outcomes[0]?.hit).toBe(true);
  });

  it('counts a miss below it', () => {
    const expected = { amount: box(100, 100, 140, 300) };
    const result = scoreLocalisation(expected, { amount: box(100, 250, 140, 450) });
    expect(result.outcomes[0]?.hit).toBe(false);
    expect(result.accuracy).toBe(0);
  });

  it('uses the per-field threshold, which is looser for a tiny box', () => {
    // A three-letter currency code occupies a small box, and small boxes make
    // IoU unforgiving for reasons unrelated to whether the field was found.
    const nearMiss = { currency: box(100, 100, 120, 160) };
    const result = scoreLocalisation(nearMiss, { currency: box(100, 118, 120, 178) });
    expect(result.outcomes[0]?.threshold).toBe(0.3);
    expect(result.outcomes[0]?.hit).toBe(true);
  });

  it('records a missing box as a miss, not as an absence', () => {
    // A model that returns no box has not located the field. Dropping it from
    // the denominator would let a model score perfectly by returning nothing.
    const result = scoreLocalisation({ amount: box(1, 1, 10, 10) }, { amount: null });
    expect(result.outcomes[0]?.missing).toBe(true);
    expect(result.accuracy).toBe(0);
  });

  it('records a box for a field that is not on the page as spurious', () => {
    const result = scoreLocalisation({}, { narration: box(1, 1, 10, 10) });
    expect(result.outcomes[0]?.spurious).toBe(true);
  });

  it('scores a document with no boxable fields as perfect rather than zero', () => {
    expect(scoreLocalisation({}, {}).accuracy).toBe(1);
  });

  it('excludes missing and spurious boxes from the IoU distribution', () => {
    const result = scoreLocalisation(
      { amount: box(0, 0, 10, 10), narration: box(20, 20, 30, 30) },
      { amount: box(0, 0, 10, 10), narration: null, totalFees: box(5, 5, 6, 6) },
    );
    // One real comparison, so one IoU value — not three.
    expect(result.ious).toHaveLength(1);
    expect(result.meanIou).toBe(1);
  });
});
