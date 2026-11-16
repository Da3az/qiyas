import { describe, expect, it } from 'vitest';
import {
  AMBIGUOUS_DATE_STYLES,
  FIELD_SPEC,
  LOCALE_NORMALISER,
  TOTAL_FIELD_WEIGHT,
  renderDate,
} from '@qiyas/schema';
import { loadManifest, loadRecord } from '../generator/corpus.ts';
import { compareScalarField } from './compare.ts';

/**
 * The known, bounded, signed scoring defect, pinned.
 *
 * An all-numeric date does not identify its field order from the string alone.
 * The prompt asks for the date exactly as printed — pushing calendar
 * conversion into the model's decoding would put it somewhere nobody can
 * inspect — so the resolution happens afterwards, in `parseDateLocale`, which
 * applies one fixed `dmy` convention.
 *
 * On the `dmy-*` documents that convention matches what was printed. On the
 * `mdy-slash` documents whose day is 12 or less it does not, and a perfectly
 * correct transcription is scored wrong no matter which model produced it.
 *
 * This file exists so the size of that defect is a committed number rather
 * than a paragraph. It is deliberately not fixed: handing the scorer the
 * generator's declared field order would grade the model against information
 * that is not on the page and that the production service would not have
 * either, and dropping the affected documents would narrow the corpus to the
 * cases the scorer already handles.
 */

interface Classified {
  id: string;
  style: string;
  iso: string;
  printed: string;
  /** The printed string reads as a different valid date under the other order. */
  reversible: boolean;
  /** Reversible, and the fixed `dmy` convention resolves it to the wrong date. */
  unwinnable: boolean;
}

async function classifyCorpus(): Promise<Classified[]> {
  const manifest = await loadManifest();
  const rows: Classified[] = [];
  for (const entry of manifest.documents) {
    // Found by identity rather than membership so the style arrives typed:
    // the manifest stores it as a plain string.
    const style = AMBIGUOUS_DATE_STYLES.find((s) => s === entry.dateStyle);
    if (style === undefined) continue;
    const record = await loadRecord(entry.id);
    const iso = record.truth.valueDateIso;
    const [, month = '', day = ''] = iso.split('-');
    const reversible = Number(day) <= 12 && Number(day) !== Number(month);
    rows.push({
      id: entry.id,
      style,
      iso,
      printed: renderDate(iso, style),
      reversible,
      unwinnable: reversible && style === 'mdy-slash',
    });
  }
  return rows;
}

describe('ambiguous all-numeric dates', () => {
  it('counts the affected documents, so the defect has a size', async () => {
    const rows = await classifyCorpus();

    // 81 documents print a date whose field order the string does not state.
    expect(rows).toHaveLength(81);

    // On 27 of those the day is 12 or less and differs from the month, so the
    // printed string is a valid date under either reading.
    expect(rows.filter((r) => r.reversible)).toHaveLength(27);

    // On 3 the fixed convention resolves to the wrong one.
    const unwinnable = rows.filter((r) => r.unwinnable);
    expect(unwinnable.map((r) => r.id)).toEqual(['doc-0000', 'doc-0057', 'doc-0120']);
  });

  it('bounds the cost in points of weighted field accuracy', async () => {
    const rows = await classifyCorpus();
    const manifest = await loadManifest();
    const unwinnable = rows.filter((r) => r.unwinnable).length;

    const ceiling =
      (unwinnable / manifest.documents.length) *
      (FIELD_SPEC.valueDate.weight / TOTAL_FIELD_WEIGHT) *
      100;

    // 3/200 documents losing 2 of 23 weight: 0.13 points — an order of
    // magnitude inside the ±0.92 interval on the figure it sits in, which is
    // exactly why reading the headline could never have surfaced it.
    expect(ceiling).toBeCloseTo(0.13, 2);
    expect(ceiling).toBeLessThan(0.92);
  });

  it('scores a correct transcription of an mdy-slash date as wrong', async () => {
    const record = await loadRecord('doc-0000');
    const printed = renderDate(record.truth.valueDateIso, 'mdy-slash');

    // The page prints 04/12/2026 and means 12 April 2026.
    expect(printed).toBe('04/12/2026');
    expect(record.truth.valueDateIso).toBe('2026-04-12');

    // A model that transcribes it perfectly still loses the field.
    const outcome = compareScalarField(
      'valueDate',
      record.truth.valueDateIso,
      printed,
      LOCALE_NORMALISER,
      record.truth.currency,
    );
    expect(outcome.verdict).not.toBe('correct');
  });

  it('scores the same transcription correct when the printed order is dmy', async () => {
    // The complement, so the test pins the convention rather than the bug: the
    // defect is the mismatch between one fixed assumption and two printing
    // conventions, not the assumption itself.
    const record = await loadRecord('doc-0000');
    const printed = renderDate(record.truth.valueDateIso, 'dmy-slash');

    expect(printed).toBe('12/04/2026');
    const outcome = compareScalarField(
      'valueDate',
      record.truth.valueDateIso,
      printed,
      LOCALE_NORMALISER,
      record.truth.currency,
    );
    expect(outcome.verdict).toBe('correct');
  });
});
