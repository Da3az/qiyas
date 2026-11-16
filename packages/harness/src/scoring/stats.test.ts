import { describe, expect, it } from 'vitest';
import {
  clusterBootstrapCI,
  decomposeVariance,
  holm,
  mcnemar,
  mean,
  naiveBinomialCI,
  pairedBootstrapCI,
  quantile,
  requiredDocuments,
  standardError,
  uncorrectedFamilyWiseErrorRate,
  variance,
  type DocumentObservation,
} from './stats.ts';

describe('basics', () => {
  it('computes mean and Bessel-corrected variance', () => {
    expect(mean([1, 2, 3, 4])).toBe(2.5);
    expect(variance([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(4.571_428_6, 6);
    expect(variance([5])).toBe(0);
  });

  it('interpolates quantiles', () => {
    const sorted = [0, 1, 2, 3, 4];
    expect(quantile(sorted, 0)).toBe(0);
    expect(quantile(sorted, 1)).toBe(4);
    expect(quantile(sorted, 0.5)).toBe(2);
    expect(quantile(sorted, 0.25)).toBe(1);
  });
});

describe('the cluster bootstrap resamples documents', () => {
  const observation = (id: string, ...repeats: number[]): DocumentObservation => ({
    documentId: id,
    repeats,
  });

  it('is deterministic, so a published interval is reproducible', () => {
    // The model's outputs are not reproducible — the provider says its seed is
    // best effort — so the resampling at least has to be.
    const data = Array.from({ length: 40 }, (_, i) => observation(`d${i}`, (i % 7) / 7));
    const a = clusterBootstrapCI(data, { iterations: 2_000 });
    const b = clusterBootstrapCI(data, { iterations: 2_000 });
    expect(a.lower).toBe(b.lower);
    expect(a.upper).toBe(b.upper);
  });

  it('collapses to a point when every document scores the same', () => {
    const data = Array.from({ length: 30 }, (_, i) => observation(`d${i}`, 0.8));
    const ci = clusterBootstrapCI(data, { iterations: 1_000 });
    expect(ci.point).toBeCloseTo(0.8, 12);
    expect(ci.halfWidthPoints).toBeCloseTo(0, 9);
  });

  it('widens as between-document spread grows', () => {
    const tight = Array.from({ length: 40 }, (_, i) => observation(`d${i}`, 0.5 + (i % 2) * 0.01));
    const loose = Array.from({ length: 40 }, (_, i) => observation(`d${i}`, 0.5 + (i % 2) * 0.5));
    const a = clusterBootstrapCI(tight, { iterations: 2_000 });
    const b = clusterBootstrapCI(loose, { iterations: 2_000 });
    expect(b.halfWidthPoints).toBeGreaterThan(a.halfWidthPoints);
  });

  it('narrows roughly as one over the square root of the document count', () => {
    const build = (n: number) =>
      Array.from({ length: n }, (_, i) => observation(`d${i}`, i % 2 === 0 ? 0 : 1));
    const small = clusterBootstrapCI(build(25), { iterations: 4_000 });
    const large = clusterBootstrapCI(build(100), { iterations: 4_000 });
    const ratio = small.halfWidthPoints / large.halfWidthPoints;
    expect(ratio).toBeGreaterThan(1.6);
    expect(ratio).toBeLessThan(2.4);
  });

  it('keeps document repeats together rather than treating them as units', () => {
    // Ten repeats of one document must not look like ten documents. If the
    // bootstrap resampled repeats, this interval would be about a third as
    // wide as the honest one.
    const perDocument = Array.from({ length: 10 }, (_, i) => observation(`d${i}`, i < 5 ? 0 : 1));
    const withRepeats = Array.from({ length: 10 }, (_, i) =>
      observation(`d${i}`, ...Array.from({ length: 10 }, () => (i < 5 ? 0 : 1))),
    );
    const a = clusterBootstrapCI(perDocument, { iterations: 3_000 });
    const b = clusterBootstrapCI(withRepeats, { iterations: 3_000 });
    // Identical document means, identical interval: repeats bought nothing,
    // which is exactly the point.
    expect(b.halfWidthPoints).toBeCloseTo(a.halfWidthPoints, 9);
  });

  it('refuses to invent an interval from a single document', () => {
    const ci = clusterBootstrapCI([observation('only', 0.5)]);
    expect(Number.isNaN(ci.lower)).toBe(true);
    expect(ci.method).toContain('too few');
  });
});

describe('the naive interval exists only to be contrasted', () => {
  it('treats every comparison as independent', () => {
    const ci = naiveBinomialCI(900, 1_000);
    expect(ci.point).toBeCloseTo(0.9, 12);
    expect(ci.halfWidthPoints).toBeCloseTo(1.86, 1);
    expect(ci.method).toContain('independent');
  });

  it('shrinks with the comparison count, which is why it is misleading', () => {
    // Thirteen fields per document means it shrinks by a factor of sqrt(13)
    // for free, without a single extra document being measured.
    const perField = naiveBinomialCI(2_340, 2_600);
    const perDocument = naiveBinomialCI(180, 200);
    expect(perField.halfWidthPoints).toBeLessThan(perDocument.halfWidthPoints);
  });
});

describe('variance decomposition from the pilot', () => {
  it('recovers a known split', () => {
    // Five documents, each with a distinct mean and the same within-document
    // spread. Between-document variance should dominate.
    const observations: DocumentObservation[] = [0.1, 0.3, 0.5, 0.7, 0.9].map((centre, i) => ({
      documentId: `d${i}`,
      repeats: [centre - 0.02, centre, centre + 0.02],
    }));
    const estimate = decomposeVariance(observations);
    expect(estimate.within).toBeCloseTo(0.0004, 6);
    expect(estimate.between).toBeGreaterThan(0.09);
    expect(estimate.icc).toBeGreaterThan(0.99);
  });

  it('reports a low correlation when documents barely differ', () => {
    const observations: DocumentObservation[] = Array.from({ length: 20 }, (_, i) => ({
      documentId: `d${i}`,
      repeats: [0.5, 0.9, 0.1, 0.6, 0.4],
    }));
    const estimate = decomposeVariance(observations);
    expect(estimate.between).toBeCloseTo(0, 6);
    expect(estimate.icc).toBeCloseTo(0, 6);
  });

  it('subtracts the within component from the observed between-document spread', () => {
    // The variance of the observed document means already contains a
    // within-document part, because the mean of R repeats still wobbles.
    // Omitting the subtraction would inflate the required N.
    const noisy: DocumentObservation[] = Array.from({ length: 30 }, (_, i) => ({
      documentId: `d${i}`,
      repeats: [i % 2 === 0 ? 0 : 1, i % 2 === 0 ? 1 : 0],
    }));
    const estimate = decomposeVariance(noisy);
    expect(estimate.within).toBeGreaterThan(0.4);
    expect(estimate.between).toBe(0);
  });
});

describe('sample size', () => {
  const estimate = { within: 0.01, between: 0.04, icc: 0.8, documents: 30, repeatsPerDocument: 10 };

  it('shrinks the standard error with documents, not with repeats alone', () => {
    const moreDocuments = standardError(estimate, 400, 1);
    const moreRepeats = standardError(estimate, 100, 10);
    expect(moreDocuments).toBeLessThan(moreRepeats);
  });

  it('has a floor that repeats cannot cross', () => {
    // As repeats grow the within term vanishes and N is governed entirely by
    // between-document variance. The formal statement of why repeating one
    // document many times cannot buy a tighter interval.
    const atTen = standardError(estimate, 100, 10);
    const atAThousand = standardError(estimate, 100, 1_000);
    const floor = Math.sqrt(estimate.between / 100);
    expect(atAThousand).toBeLessThan(atTen);
    expect(atAThousand).toBeGreaterThan(floor * 0.999);
  });

  it('solves for the documents a target half-width needs', () => {
    const n = requiredDocuments(estimate, 0.02, 1);
    expect(standardError(estimate, n, 1) * 1.959_964).toBeLessThanOrEqual(0.02);
    expect(standardError(estimate, n - 1, 1) * 1.959_964).toBeGreaterThan(0.02);
  });

  it('asks for fewer documents when repeats absorb within-document noise', () => {
    expect(requiredDocuments(estimate, 0.02, 10)).toBeLessThan(
      requiredDocuments(estimate, 0.02, 1),
    );
  });
});

describe('paired comparison', () => {
  it('eliminates between-document variance', () => {
    // Two versions differing by a constant on every document: unpaired, the
    // spread across documents swamps the difference; paired, it cancels
    // completely. That extra power at the same N and the same spend is why
    // the regression gate is paired rather than a floor on an absolute metric.
    const pairs = Array.from({ length: 40 }, (_, i) => ({
      documentId: `d${i}`,
      baseline: (i % 10) / 10,
      candidate: (i % 10) / 10 + 0.05,
    }));
    const paired = pairedBootstrapCI(pairs, { iterations: 3_000 });
    expect(paired.point).toBeCloseTo(0.05, 9);
    expect(paired.halfWidthPoints).toBeCloseTo(0, 6);

    const unpaired = clusterBootstrapCI(
      pairs.map((p) => ({ documentId: p.documentId, repeats: [p.candidate] })),
      { iterations: 3_000 },
    );
    expect(unpaired.halfWidthPoints).toBeGreaterThan(5);
  });
});

describe('McNemar, exact rather than approximate', () => {
  it('matches a hand-computed exact p-value', () => {
    // b = 10, c = 2. Two-sided exact p = 2 * P(X <= 2) for X ~ Bin(12, 0.5)
    //                                 = 2 * (1 + 12 + 66) / 4096.
    expect(mcnemar(10, 2).pValue).toBeCloseTo((2 * 79) / 4096, 9);
  });

  it('caps a symmetric split at one', () => {
    expect(mcnemar(5, 5).pValue).toBe(1);
  });

  it('returns one when nothing is discordant', () => {
    // A field both versions got right says nothing about which is better.
    expect(mcnemar(0, 0, 500).pValue).toBe(1);
  });

  it('gets more decisive as the discordant split becomes lopsided', () => {
    expect(mcnemar(20, 0).pValue).toBeLessThan(mcnemar(10, 2).pValue);
  });

  it('ignores the concordant count entirely', () => {
    expect(mcnemar(8, 2, 10).pValue).toBe(mcnemar(8, 2, 10_000).pValue);
  });
});

describe('multiplicity', () => {
  it('names the error rate an uncorrected family would carry', () => {
    // Four metrics across two languages and five difficulty tags is about
    // thirty-five tests: one or two spurious trips per pull request, forever,
    // with no bug present.
    expect(uncorrectedFamilyWiseErrorRate(35)).toBeGreaterThan(0.8);
    expect(uncorrectedFamilyWiseErrorRate(4)).toBeCloseTo(0.185_5, 3);
  });

  it('applies the step-down correction in order', () => {
    const results = holm([
      { item: 'a', pValue: 0.001 },
      { item: 'b', pValue: 0.013 },
      { item: 'c', pValue: 0.04 },
      { item: 'd', pValue: 0.5 },
    ]);
    expect(results.map((r) => r.adjustedAlpha)).toEqual([0.05 / 4, 0.05 / 3, 0.05 / 2, 0.05 / 1]);
    expect(results.map((r) => r.rejected)).toEqual([true, true, false, false]);
  });

  it('stops rejecting once a test fails, even if a later one is small', () => {
    // Step-down: testing each p-value independently against its own level
    // would not control the family-wise error rate.
    const results = holm([
      { item: 'big', pValue: 0.9 },
      { item: 'small', pValue: 0.02 },
    ]);
    const byItem = new Map(results.map((r) => [r.item, r.rejected]));
    expect(byItem.get('small')).toBe(true);
    expect(byItem.get('big')).toBe(false);
  });

  it('preserves input order in its output', () => {
    const results = holm([
      { item: 'z', pValue: 0.4 },
      { item: 'a', pValue: 0.001 },
    ]);
    expect(results.map((r) => r.item)).toEqual(['z', 'a']);
  });

  it('is more powerful than plain Bonferroni at the same level', () => {
    const results = holm([
      { item: 'a', pValue: 0.001 },
      { item: 'b', pValue: 0.02 },
      { item: 'c', pValue: 0.03 },
      { item: 'd', pValue: 0.04 },
    ]);
    const bonferroniWouldReject = [0.001, 0.02, 0.03, 0.04].map((p) => p <= 0.05 / 4);
    const holmRejects = results.map((r) => r.rejected);
    expect(holmRejects.filter(Boolean).length).toBeGreaterThanOrEqual(
      bonferroniWouldReject.filter(Boolean).length,
    );
  });
});
