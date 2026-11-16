import { describe, expect, it } from 'vitest';
import { canonicalJson, isValidIban, LOCALE_NORMALISER } from '@qiyas/schema';
import { loadManifest, loadRecord } from '../generator/corpus.ts';
import type { DocumentRecord } from '../generator/manifest.ts';
import { fitMajorityClass, MAJORITY_CLASS_COST_USD } from './baseline.ts';
import { aggregate, scoreDocument } from './score.ts';

const manifest = await loadManifest();
const records: DocumentRecord[] = [];
for (const entry of manifest.documents) records.push(await loadRecord(entry.id));

const model = fitMajorityClass(records);

describe('the control is fitted deterministically', () => {
  it('produces the same prediction every time', () => {
    expect(canonicalJson(fitMajorityClass(records).prediction)).toBe(
      canonicalJson(model.prediction),
    );
  });

  it('breaks ties by sorted key rather than by iteration order', () => {
    const shuffled = [...records].reverse();
    expect(canonicalJson(fitMajorityClass(shuffled).prediction)).toBe(
      canonicalJson(model.prediction),
    );
  });

  it('costs nothing, which is what makes it a floor rather than a competitor', () => {
    expect(MAJORITY_CLASS_COST_USD).toBe(0);
  });
});

describe('what a document-blind predictor gets for free', () => {
  const scores = records.map((record) =>
    scoreDocument({
      documentId: record.spec.id,
      truth: record.truth,
      expectedBoxes: record.boxes,
      prediction: model.prediction,
      // The same comparators and the same normaliser as every model row.
      // Scoring the control more leniently would be the easiest possible way
      // to make every other row look good.
      normaliser: LOCALE_NORMALISER,
    }),
  );
  const metrics = aggregate(scores);

  it('is well above zero, which is the whole reason the row exists', () => {
    // Publishing a model's accuracy without this number lets a reader assume
    // the floor is zero. It is not.
    expect(metrics.fieldAccuracy).toBeGreaterThan(0.05);
  });

  it('is well below a usable system, so it is a floor and not a rival', () => {
    expect(metrics.fieldAccuracy).toBeLessThan(0.4);
  });

  it('gets the currency right a large fraction of the time', () => {
    // SAR is a plurality of the corpus by design. This is the clearest single
    // illustration of an accuracy point that costs nothing.
    const currency = scores.map((s) => s.outcomes.find((o) => o.key === 'currency')?.score ?? 0);
    const rate = currency.reduce((a, b) => a + b, 0) / currency.length;
    expect(rate).toBeGreaterThan(0.3);
  });

  it('scores on the fee fields, because fee values come from a small menu', () => {
    const fees = scores.map((s) => s.outcomes.find((o) => o.key === 'fees')?.score ?? 0);
    expect(fees.reduce((a, b) => a + b, 0) / fees.length).toBeGreaterThan(0.05);
  });

  it('never fabricates, because the mode of a mostly-absent field is null', () => {
    // Worth stating: the control has a zero hallucination rate, so a model
    // row with a non-zero one is strictly worse on that column than doing
    // nothing at all.
    expect(metrics.hallucinationRate).toBe(0);
  });

  it('emits a wrong IBAN whose checksum passes — the plausible-substitution class', () => {
    // The modal IBAN is a real IBAN belonging to the wrong account. It
    // survives every check short of comparing it with the source, which is
    // precisely the failure the arithmetic cross-checks exist to catch.
    expect(model.prediction.beneficiaryIban).not.toBeNull();
    expect(isValidIban(model.prediction.beneficiaryIban ?? '')).toBe(true);
    expect(metrics.plausibleSubstitutionRate).toBeGreaterThan(0.1);
  });

  it('gets almost nothing on localisation, so that metric is not free', () => {
    // The median box per field is the strongest document-blind guess
    // available, and it still fails: layout varies enough across eight
    // templates that grounding has to be earned.
    expect(metrics.localisationAccuracy).toBeLessThan(0.1);
  });

  it('scores both languages similarly, because it never reads either', () => {
    const byLanguage = new Map<string, number[]>();
    for (const [i, record] of records.entries()) {
      const list = byLanguage.get(record.spec.language) ?? [];
      list.push(scores[i]?.weighted ?? 0);
      byLanguage.set(record.spec.language, list);
    }
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const ar = mean(byLanguage.get('ar') ?? [0]);
    const en = mean(byLanguage.get('en') ?? [0]);
    expect(Math.abs(ar - en)).toBeLessThan(0.05);
  });
});
