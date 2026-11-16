import { describe, expect, it } from 'vitest';
import {
  agreementReport,
  baseRate,
  cohensKappa,
  confusion,
  gwetAC1,
  intraRaterReport,
  rawAgreement,
  type Label,
  type RatingPair,
} from './agreement.ts';

function pairs(spec: Array<[Label, Label, number]>, stratum?: string): RatingPair[] {
  const out: RatingPair[] = [];
  let i = 0;
  for (const [human, judge, count] of spec) {
    for (let k = 0; k < count; k += 1) {
      out.push({
        itemId: `item-${i++}`,
        human,
        judge,
        ...(stratum === undefined ? {} : { stratum }),
      });
    }
  }
  return out;
}

describe('the antipattern this module exists to prevent', () => {
  it('gives a judge that passes everything a chance-corrected agreement of zero', () => {
    // 80 pass, 20 fail from the human; the judge says pass to all 100. Raw
    // agreement is 80%, which reads like a working judge and is not one.
    const allPass = pairs([
      ['pass', 'pass', 80],
      ['fail', 'pass', 20],
    ]);
    const m = confusion(allPass);
    expect(rawAgreement(m)).toBeCloseTo(0.8, 12);
    expect(cohensKappa(m)).toBeCloseTo(0, 12);
    expect(gwetAC1(m)).toBeLessThan(rawAgreement(m));
  });

  it('reports the base rate, which is what makes that obvious at a glance', () => {
    const report = agreementReport(
      pairs([
        ['pass', 'pass', 80],
        ['fail', 'pass', 20],
      ]),
    );
    expect(report.baseRate).toBeCloseTo(0.8, 12);
    expect(report.rawAgreement).toBeCloseTo(0.8, 12);
    expect(report.cohensKappa.point).toBeCloseTo(0, 12);
  });
});

describe('the statistics', () => {
  it('is 1 for perfect agreement', () => {
    const m = confusion(
      pairs([
        ['pass', 'pass', 50],
        ['fail', 'fail', 50],
      ]),
    );
    expect(rawAgreement(m)).toBe(1);
    expect(cohensKappa(m)).toBeCloseTo(1, 12);
    expect(gwetAC1(m)).toBeCloseTo(1, 12);
  });

  it('is negative when the raters disagree worse than chance', () => {
    const m = confusion(
      pairs([
        ['pass', 'fail', 40],
        ['fail', 'pass', 40],
        ['pass', 'pass', 10],
        ['fail', 'fail', 10],
      ]),
    );
    expect(cohensKappa(m)).toBeLessThan(0);
  });

  it('matches a hand-computed kappa', () => {
    // bothPass 40, humanOnly 10, judgeOnly 10, bothFail 40.
    // po = 0.8; human pass 0.5, judge pass 0.5; pe = 0.5; kappa = 0.6.
    const m = confusion(
      pairs([
        ['pass', 'pass', 40],
        ['pass', 'fail', 10],
        ['fail', 'pass', 10],
        ['fail', 'fail', 40],
      ]),
    );
    expect(cohensKappa(m)).toBeCloseTo(0.6, 12);
  });

  it('shows the kappa paradox: AC1 stays stable where kappa collapses', () => {
    // 95 of 100 agreed, but almost everything is "pass". Kappa drops far
    // below the raw figure; AC1 does not. That difference is the whole reason
    // both are reported.
    const skewed = pairs([
      ['pass', 'pass', 93],
      ['pass', 'fail', 3],
      ['fail', 'pass', 2],
      ['fail', 'fail', 2],
    ]);
    const m = confusion(skewed);
    expect(rawAgreement(m)).toBeCloseTo(0.95, 12);
    expect(gwetAC1(m)).toBeGreaterThan(cohensKappa(m) + 0.2);
  });

  it('leads with AC1 when the labels are skewed, and says why', () => {
    const report = agreementReport(
      pairs([
        ['pass', 'pass', 93],
        ['pass', 'fail', 3],
        ['fail', 'pass', 2],
        ['fail', 'fail', 2],
      ]),
    );
    expect(report.recommended).toBe('gwetAC1');
    expect(report.recommendationReason).toContain('skewed');
  });

  it('leads with kappa when the labels are near balanced', () => {
    const report = agreementReport(
      pairs([
        ['pass', 'pass', 40],
        ['pass', 'fail', 10],
        ['fail', 'pass', 10],
        ['fail', 'fail', 40],
      ]),
    );
    expect(report.recommended).toBe('cohensKappa');
  });
});

describe('intervals, because a point estimate at this n means little', () => {
  it('reports an interval wide enough to matter at small n', () => {
    const small = pairs([
      ['pass', 'pass', 20],
      ['pass', 'fail', 3],
      ['fail', 'pass', 2],
      ['fail', 'fail', 5],
    ]);
    const report = agreementReport(small);
    expect(report.gwetAC1.halfWidthPoints).toBeGreaterThan(5);
    expect(report.gwetAC1.lower).toBeLessThan(report.gwetAC1.point);
    expect(report.gwetAC1.upper).toBeGreaterThan(report.gwetAC1.point);
  });

  it('narrows as n grows', () => {
    const shape: Array<[Label, Label, number]> = [
      ['pass', 'pass', 20],
      ['pass', 'fail', 3],
      ['fail', 'pass', 2],
      ['fail', 'fail', 5],
    ];
    const small = agreementReport(pairs(shape));
    const large = agreementReport(
      pairs(shape.map<[Label, Label, number]>(([h, j, c]) => [h, j, c * 10])),
    );
    expect(large.gwetAC1.halfWidthPoints).toBeLessThan(small.gwetAC1.halfWidthPoints);
  });

  it('is deterministic', () => {
    const data = pairs([
      ['pass', 'pass', 30],
      ['pass', 'fail', 5],
      ['fail', 'fail', 10],
    ]);
    expect(agreementReport(data).gwetAC1.lower).toBe(agreementReport(data).gwetAC1.lower);
  });

  it('refuses to invent an interval from a single item', () => {
    const report = agreementReport(pairs([['pass', 'pass', 1]]));
    expect(Number.isNaN(report.gwetAC1.lower)).toBe(true);
    expect(report.gwetAC1.method).toContain('too few');
  });
});

describe('disaggregation, because pooled agreement hides structure', () => {
  it('reports each stratum separately', () => {
    // Perfect agreement on English, poor on Arabic. Pooled, this reads as
    // decent; disaggregated, it names where the judge cannot be trusted.
    const english = pairs(
      [
        ['pass', 'pass', 40],
        ['fail', 'fail', 10],
      ],
      'en',
    );
    const arabic = pairs(
      [
        ['pass', 'fail', 15],
        ['fail', 'pass', 10],
        ['pass', 'pass', 25],
      ],
      'ar',
    );
    const report = agreementReport([...english, ...arabic]);

    expect(report.rawAgreement).toBeGreaterThan(0.7);
    const byStratum = new Map(report.byStratum.map((s) => [s.stratum, s]));
    expect(byStratum.get('en')?.rawAgreement).toBe(1);
    expect(byStratum.get('ar')?.rawAgreement ?? 1).toBeLessThan(0.6);
  });

  it('reports n per stratum, since a small one resolves nothing', () => {
    const report = agreementReport([
      ...pairs([['pass', 'pass', 50]], 'en'),
      ...pairs([['pass', 'fail', 3]], 'ar'),
    ]);
    const byStratum = new Map(report.byStratum.map((s) => [s.stratum, s.n]));
    expect(byStratum.get('ar')).toBe(3);
  });
});

describe('the intra-rater ceiling', () => {
  it('measures the annotator against themselves', () => {
    // Without this there is no way to tell "the judge is wrong" from "the task
    // is ambiguous". A judge at 0.72 against a ceiling of 0.75 is doing about
    // as well as the task allows; the same number against a ceiling of 0.95 is
    // a judge with a real problem.
    const relabelled = pairs([
      ['pass', 'pass', 35],
      ['pass', 'fail', 5],
      ['fail', 'fail', 10],
    ]);
    const ceiling = intraRaterReport(relabelled, 14);
    expect(ceiling.n).toBe(50);
    expect(ceiling.rawAgreement).toBeCloseTo(0.9, 12);
    expect(ceiling.gapDays).toBe(14);
  });

  it('records the gap, so a same-day relabel is visible as one', () => {
    // Relabelling immediately measures short-term memory, not the task's
    // ambiguity, and would overstate the ceiling.
    expect(intraRaterReport(pairs([['pass', 'pass', 10]]), 0).gapDays).toBe(0);
    expect(intraRaterReport(pairs([['pass', 'pass', 10]]), null).gapDays).toBeNull();
  });
});

describe('the base rate', () => {
  it('is the human pass rate, not the judge one', () => {
    const m = confusion(
      pairs([
        ['pass', 'fail', 70],
        ['fail', 'fail', 30],
      ]),
    );
    expect(baseRate(m)).toBeCloseTo(0.7, 12);
  });
});
