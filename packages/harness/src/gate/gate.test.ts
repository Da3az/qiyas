import { describe, expect, it } from 'vitest';
import type { DocumentRow, EvalResult } from '../scoring/eval-result.ts';
import { uncorrectedFamilyWiseErrorRate } from '../scoring/stats.ts';
import { GATED_METRICS, formatGateReport, runGate } from './gate.ts';

/**
 * The gate is tested on two opposite failures: missing a real regression, and
 * tripping on noise. Either one makes it worthless, in opposite ways.
 */

function row(id: string, overrides: Partial<DocumentRow> = {}): DocumentRow {
  return {
    documentId: id,
    weighted: 0.9,
    fabricated: 0,
    fabricationOpportunities: 2,
    omitted: 1,
    presentFields: 10,
    localisation: 0.8,
    costUsd: 0.002,
    fieldCorrect: { amount: true, reference: true, valueDate: true },
    ...overrides,
  };
}

function result(rows: DocumentRow[], corpusHash = 'corpus-a'): EvalResult {
  return {
    provenance: { corpusHash } as EvalResult['provenance'],
    perDocument: rows,
  } as EvalResult;
}

const ids = Array.from({ length: 120 }, (_, i) => `doc-${String(i).padStart(4, '0')}`);

/**
 * A pilot variance estimate. Supplied to almost every case below, because the
 * gate only *blocks* when one exists — without it there is no honest threshold
 * for practical significance and it reports without failing a build.
 */
const estimate = (within: number, between: number) => ({
  within,
  between,
  icc: between / (within + between),
  documents: 30,
  repeatsPerDocument: 10,
});

/**
 * Pilot variance per gated metric. Per-metric and not shared, because accuracy
 * is a proportion and cost is in dollars — one estimate for both sets the cost
 * threshold three orders of magnitude too wide.
 */
const PILOT = {
  fieldAccuracy: estimate(0.004, 0.02),
  hallucinationRate: estimate(0.002, 0.01),
  omissionRate: estimate(0.003, 0.015),
  costPerDocument: estimate(2e-8, 1e-7),
};

describe('what the gate watches', () => {
  it('gates four metrics and no slices', () => {
    // Gating four metrics across two languages and five tags would be about
    // thirty-five tests: one or two spurious trips per pull request forever,
    // with no bug present.
    expect(GATED_METRICS.map((m) => m.id)).toEqual([
      'fieldAccuracy',
      'hallucinationRate',
      'omissionRate',
      'costPerDocument',
    ]);
  });

  it('names an error rate worth correcting', () => {
    expect(uncorrectedFamilyWiseErrorRate(4)).toBeGreaterThan(0.18);
  });
});

describe('it catches a real regression', () => {
  it('fails on an accuracy drop that exceeds what the run can resolve', () => {
    // Every document drops by 10 points. Paired, that is unmistakable.
    const baseline = result(ids.map((id) => row(id, { weighted: 0.9 })));
    const candidate = result(ids.map((id) => row(id, { weighted: 0.8 })));
    const report = runGate(baseline, candidate, { pilot: PILOT });

    expect(report.passed).toBe(false);
    const accuracy = report.comparisons.find((c) => c.id === 'fieldAccuracy');
    expect(accuracy?.regressed).toBe(true);
    expect(accuracy?.delta).toBeCloseTo(-0.1, 6);
  });

  it('fails on a hallucination increase, which is lower-is-better', () => {
    const baseline = result(ids.map((id) => row(id, { fabricated: 0 })));
    const candidate = result(ids.map((id) => row(id, { fabricated: 1 })));
    const report = runGate(baseline, candidate, { pilot: PILOT });
    expect(report.comparisons.find((c) => c.id === 'hallucinationRate')?.regressed).toBe(true);
  });

  it('fails on a cost increase', () => {
    const baseline = result(ids.map((id) => row(id, { costUsd: 0.002 })));
    const candidate = result(ids.map((id) => row(id, { costUsd: 0.004 })));
    const report = runGate(baseline, candidate, { pilot: PILOT });
    expect(report.comparisons.find((c) => c.id === 'costPerDocument')?.regressed).toBe(true);
  });

  it('does not fire on an improvement', () => {
    const baseline = result(ids.map((id) => row(id, { weighted: 0.8 })));
    const candidate = result(ids.map((id) => row(id, { weighted: 0.9 })));
    expect(runGate(baseline, candidate, { pilot: PILOT }).passed).toBe(true);
  });
});

describe('it does not trip on noise', () => {
  it('passes when the two runs are identical', () => {
    const rows = ids.map((id, i) => row(id, { weighted: 0.5 + (i % 17) / 40 }));
    expect(runGate(result(rows), result(rows), { pilot: PILOT }).passed).toBe(true);
  });

  it('passes on symmetric document-level jitter with no systematic shift', () => {
    // Half the documents go up, half go down, by the same amount. A floor on
    // an absolute metric could well trip here; a paired test must not.
    const baseline = result(ids.map((id, i) => row(id, { weighted: 0.6 + (i % 9) / 30 })));
    const candidate = result(
      ids.map((id, i) => row(id, { weighted: 0.6 + (i % 9) / 30 + (i % 2 === 0 ? 0.05 : -0.05) })),
    );
    expect(runGate(baseline, candidate, { pilot: PILOT }).passed).toBe(true);
  });

  it('passes on a regression smaller than the run can resolve', () => {
    // Statistically certain and practically meaningless: every document drops
    // by a thousandth of a point. Significance is necessary but not
    // sufficient, or a build fails for a rounding difference.
    const baseline = result(ids.map((id) => row(id, { weighted: 0.9 })));
    const candidate = result(ids.map((id) => row(id, { weighted: 0.899 })));
    const report = runGate(baseline, candidate, { pilot: PILOT });
    const accuracy = report.comparisons.find((c) => c.id === 'fieldAccuracy');
    expect(accuracy?.regressed).toBe(false);
    expect(report.passed).toBe(true);
  });

  it('refuses to block at all without a pilot, and says so', () => {
    // A threshold has to come from a measurement of variance, not from the
    // comparison it is judging. Without one the gate reports significance and
    // declines to fail the build.
    const baseline = result(ids.map((id) => row(id, { weighted: 0.9 })));
    const candidate = result(ids.map((id) => row(id, { weighted: 0.6 })));
    const withoutPilot = runGate(baseline, candidate);

    expect(withoutPilot.advisoryOnly).toBe(true);
    expect(withoutPilot.passed).toBe(true);
    const accuracy = withoutPilot.comparisons.find((c) => c.id === 'fieldAccuracy');
    expect(accuracy?.significant).toBe(true);
    expect(accuracy?.regressed).toBe(false);
    expect(accuracy?.minimumDetectableEffect).toBeNull();
    expect(withoutPilot.notes.join(' ')).toContain('ADVISORY ONLY');

    expect(runGate(baseline, candidate, { pilot: PILOT }).passed).toBe(false);
  });

  it('carries the units of each metric into its own threshold', () => {
    // A doubling of cost per document is a fraction of a cent. Judged against
    // an accuracy-scale threshold it would wave straight through.
    const baseline = result(ids.map((id) => row(id, { costUsd: 0.002 })));
    const candidate = result(ids.map((id) => row(id, { costUsd: 0.004 })));
    const cost = runGate(baseline, candidate, { pilot: PILOT }).comparisons.find(
      (c) => c.id === 'costPerDocument',
    );
    expect(cost?.minimumDetectableEffect).toBeLessThan(0.002);
    expect(cost?.regressed).toBe(true);
  });
});

describe('multiplicity', () => {
  it('applies the Holm correction across the gated metrics', () => {
    const baseline = result(ids.map((id) => row(id, { weighted: 0.9 })));
    const candidate = result(ids.map((id) => row(id, { weighted: 0.8 })));
    const report = runGate(baseline, candidate, { pilot: PILOT });
    const alphas = report.comparisons.map((c) => c.adjustedAlpha).sort((x, y) => x - y);
    expect(alphas[0]).toBeCloseTo(0.05 / 4, 12);
    expect(report.familyWiseErrorRate).toBe(0.05);
  });
});

describe('pairing', () => {
  it('compares only the documents present in both runs, and says so', () => {
    const baseline = result(ids.slice(0, 100).map((id) => row(id)));
    const candidate = result(ids.slice(20, 120).map((id) => row(id)));
    const report = runGate(baseline, candidate, { pilot: PILOT });
    expect(report.pairedDocuments).toBe(80);
    expect(report.baselineOnly).toHaveLength(20);
    expect(report.candidateOnly).toHaveLength(20);
    expect(report.notes.join(' ')).toContain('present in both');
  });

  it('flags a corpus-hash mismatch, which makes the comparison meaningless', () => {
    // Not merely noisier: the documents on the two sides are not the same
    // documents, so pairing them is arithmetic without meaning.
    const rows = ids.map((id) => row(id));
    const report = runGate(result(rows, 'corpus-a'), result(rows, 'corpus-b'));
    expect(report.notes.join(' ')).toContain('corpus hash differs');
  });
});

describe('McNemar is reported beside the bootstrap', () => {
  it('counts discordant fields in both directions', () => {
    const baseline = result(
      ids.map((id) => row(id, { fieldCorrect: { amount: true, reference: true } })),
    );
    const candidate = result(
      ids.map((id) => row(id, { fieldCorrect: { amount: false, reference: true } })),
    );
    const report = runGate(baseline, candidate, { pilot: PILOT });
    expect(report.mcnemar.baselineOnly).toBe(ids.length);
    expect(report.mcnemar.candidateOnly).toBe(0);
    expect(report.mcnemar.pValue).toBeLessThan(0.001);
  });

  it('reports no discordance when the field sets agree', () => {
    const rows = ids.map((id) => row(id));
    const report = runGate(result(rows), result(rows), { pilot: PILOT });
    expect(report.mcnemar.pValue).toBe(1);
  });
});

describe('the pull-request comment', () => {
  it('renders a table naming the policy', () => {
    const baseline = result(ids.map((id) => row(id, { weighted: 0.9 })));
    const candidate = result(ids.map((id) => row(id, { weighted: 0.8 })));
    const text = formatGateReport(runGate(baseline, candidate, { pilot: PILOT }));
    expect(text).toContain('field accuracy');
    expect(text).toContain('REGRESSED');
    expect(text).toContain('Holm-corrected');
    expect(text).toContain('ungated');
    expect(text).toContain('McNemar');
  });
});
