import { describe, expect, it } from 'vitest';
import {
  AMBIGUOUS_DATE_STYLES,
  gregorianIsoToHijri,
  hijriToGregorianIso,
  isValidIsoDate,
  parseDateLocale,
  parseDateNaive,
  renderDate,
  type DateStyle,
} from './dates.ts';

/**
 * These fixtures are the ICU canary.
 *
 * `Intl` resolves the Umm al-Qura calendar from the runtime's bundled ICU data.
 * If a Node upgrade changes that data, every Hijri date the generator renders
 * moves — silently, with no code change, under published accuracy figures. A
 * failing assertion here is the signal to regenerate the corpus deliberately
 * and re-run the affected rows, rather than discovering a drift as an
 * unexplained accuracy delta.
 *
 * Recorded with the ICU build they were taken on, so the failure message has
 * somewhere to point.
 */
const HIJRI_FIXTURES: Array<[gregorian: string, hijri: string]> = [
  ['2025-02-28', '1446-08-29'],
  ['2026-01-01', '1447-07-12'],
  ['2026-03-14', '1447-09-25'],
  ['2026-07-16', '1448-02-02'],
  ['2026-11-16', '1448-06-06'],
  ['2026-12-31', '1448-07-22'],
];

const fmt = (h: { year: number; month: number; day: number }) =>
  `${h.year}-${String(h.month).padStart(2, '0')}-${String(h.day).padStart(2, '0')}`;

describe('Hijri conversion is pinned to the ICU build', () => {
  it.each(HIJRI_FIXTURES)('%s is %s in Umm al-Qura', (gregorian, hijri) => {
    expect(fmt(gregorianIsoToHijri(gregorian))).toBe(hijri);
  });

  it.each(HIJRI_FIXTURES)('inverts %s without disagreeing with Intl', (gregorian, hijri) => {
    const [y = '', m = '', d = ''] = hijri.split('-');
    expect(hijriToGregorianIso({ year: Number(y), month: Number(m), day: Number(d) })).toBe(
      gregorian,
    );
  });

  it('refuses a Hijri date no Gregorian day maps to', () => {
    expect(() => hijriToGregorianIso({ year: 1447, month: 13, day: 1 })).toThrow(RangeError);
  });
});

describe('ISO validation', () => {
  it.each(['2026-11-16', '2024-02-29'])('accepts %s', (s) => {
    expect(isValidIsoDate(s)).toBe(true);
  });

  it.each(['2026-02-30', '2025-02-29', '2026-13-01', '16/11/2026', '2026-11-16T00:00:00Z'])(
    'rejects %s',
    (s) => {
      expect(isValidIsoDate(s)).toBe(false);
    },
  );
});

describe('the naive parser accepts ISO and nothing else', () => {
  // v0 and v1 use this. Everything else the corpus prints scores as wrong, and
  // that gap is what v2 closes.
  it('accepts ISO', () => {
    expect(parseDateNaive(' 2026-03-14 ')).toBe('2026-03-14');
  });

  it.each<DateStyle>(['dmy-slash', 'mdy-slash', 'dmy-dot', 'arabic-month-name', 'hijri-arabic'])(
    'returns null for %s',
    (style) => {
      expect(parseDateNaive(renderDate('2026-03-14', style))).toBeNull();
    },
  );
});

describe('the locale parser round-trips every style the generator renders', () => {
  const styles: DateStyle[] = [
    'iso',
    'dmy-slash',
    'dmy-dot',
    'arabic-month-name',
    'english-month-name',
    'hijri-arabic',
    'hijri-numeric',
  ];

  it.each(styles)('round-trips %s', (style) => {
    const printed = renderDate('2026-03-14', style);
    expect(parseDateLocale(printed)).toBe('2026-03-14');
  });

  it('needs the declared numeric order for month-day-year, and says so', () => {
    // `03/14/2026` is unambiguous only because 14 cannot be a month. The
    // generator records the style per document so the slice is reportable
    // rather than being a coin flip folded into overall date accuracy.
    const printed = renderDate('2026-03-04', 'mdy-slash');
    expect(printed).toBe('03/04/2026');
    expect(parseDateLocale(printed, { numericOrder: 'mdy' })).toBe('2026-03-04');
    expect(parseDateLocale(printed, { numericOrder: 'dmy' })).toBe('2026-04-03');
    expect(AMBIGUOUS_DATE_STYLES).toContain('mdy-slash');
  });

  it('tolerates the Arabic folding the locale text chain performs', () => {
    expect(parseDateLocale('2 ربيع الاخر 1448')).toBe(parseDateLocale('2 ربيع الآخر 1448'));
  });

  it('returns null rather than guessing on unparseable input', () => {
    for (const s of ['', 'yesterday', '2026', 'Q1 2026', '32/13/2026']) {
      expect(parseDateLocale(s)).toBeNull();
    }
  });
});
