/**
 * Date handling, including the Hijri calendar.
 *
 * Hijri dates are genuinely common on Arabic financial documents, often
 * printed alongside or instead of the Gregorian date, so a corpus without them
 * would not be measuring the language slice it claims to measure.
 *
 * **Every `Intl` call here pins both the calendar and the numbering system
 * explicitly** — `-u-ca-islamic-umalqura-nu-latn` or `-nu-arab`, never a bare
 * locale tag. Default calendars and default numbering systems are ICU-version
 * dependent and have changed; a bare `ar-SA` would silently yield different
 * digits, and possibly a different calendar, after a runtime upgrade. That
 * would move the corpus without any code change. There is a test pinning known
 * conversions so an ICU change trips a red build instead of shifting the
 * rendered documents underneath a published accuracy figure.
 */

export const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidIsoDate(s: string): boolean {
  const m = ISO_DATE_RE.exec(s);
  if (m === null) return false;
  const [, y = '', mo = '', d = ''] = m;
  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  return (
    date.getUTCFullYear() === Number(y) &&
    date.getUTCMonth() === Number(mo) - 1 &&
    date.getUTCDate() === Number(d)
  );
}

export function toIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function isoToUtc(iso: string): Date {
  const m = ISO_DATE_RE.exec(iso);
  if (m === null) throw new RangeError(`not an ISO date: ${iso}`);
  const [, y = '', mo = '', d = ''] = m;
  return new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
}

export function utcToIso(date: Date): string {
  return toIsoDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

// ---------------------------------------------------------------------------
// Month names
// ---------------------------------------------------------------------------

/**
 * Gregorian month names as printed in Saudi and Gulf usage. The Levantine and
 * Iraqi set (كانون الثاني, شباط, ...) is deliberately not included: mixing both
 * conventions in one corpus would make an Arabic-slice accuracy drop
 * ambiguous between "the model cannot read Arabic months" and "our corpus used
 * two incompatible naming systems".
 */
export const ARABIC_GREGORIAN_MONTHS = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
] as const;

export const ENGLISH_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export const HIJRI_MONTHS = [
  'محرم',
  'صفر',
  'ربيع الأول',
  'ربيع الآخر',
  'جمادى الأولى',
  'جمادى الآخرة',
  'رجب',
  'شعبان',
  'رمضان',
  'شوال',
  'ذو القعدة',
  'ذو الحجة',
] as const;

// ---------------------------------------------------------------------------
// Hijri conversion
// ---------------------------------------------------------------------------

export interface HijriDate {
  year: number;
  month: number;
  day: number;
}

/**
 * Umm al-Qura, the civil calendar used in Saudi Arabia, pinned by name.
 * Latin digits so the parse is on numbers, not on glyphs; rendering in
 * Arabic-Indic digits is a separate, explicit step in the generator.
 */
const HIJRI_LOCALE = 'en-u-ca-islamic-umalqura-nu-latn';

const hijriParts = new Intl.DateTimeFormat(HIJRI_LOCALE, {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  timeZone: 'UTC',
});

export function gregorianIsoToHijri(iso: string): HijriDate {
  const parts = hijriParts.formatToParts(isoToUtc(iso));
  const get = (type: Intl.DateTimeFormatPartTypes): number => {
    const part = parts.find((p) => p.type === type);
    if (part === undefined) throw new Error(`Intl returned no ${type} part`);
    return Number.parseInt(part.value, 10);
  };
  return { year: get('year'), month: get('month'), day: get('day') };
}

/** Mean length of a Hijri year in days, used only to seed the inverse search. */
const HIJRI_MEAN_YEAR_DAYS = 354.36707;
/** 1 Muharram 1 AH in the proleptic Gregorian calendar. */
const HIJRI_EPOCH_UTC = Date.UTC(622, 6, 19);
const DAY_MS = 86_400_000;

/**
 * Invert the conversion by search rather than by arithmetic.
 *
 * Umm al-Qura is a tabular calendar whose month lengths come from a published
 * table, not from a formula, so a closed-form inverse would be an
 * approximation that disagrees with `Intl` on some dates. Searching a window
 * around an estimate and asking `Intl` to confirm guarantees the two
 * directions agree by construction — which matters because the generator
 * renders through one direction and the scorer parses through the other.
 */
export function hijriToGregorianIso(h: HijriDate): string {
  const estimateDays =
    (h.year - 1) * HIJRI_MEAN_YEAR_DAYS + (h.month - 1) * (HIJRI_MEAN_YEAR_DAYS / 12) + h.day;
  const estimate = HIJRI_EPOCH_UTC + Math.round(estimateDays) * DAY_MS;

  for (let offset = 0; offset <= 20; offset += 1) {
    for (const sign of offset === 0 ? [0] : [-1, 1]) {
      const candidate = new Date(estimate + sign * offset * DAY_MS);
      const got = gregorianIsoToHijri(utcToIso(candidate));
      if (got.year === h.year && got.month === h.month && got.day === h.day) {
        return utcToIso(candidate);
      }
    }
  }
  throw new RangeError(`no Gregorian date maps to Hijri ${h.year}-${h.month}-${h.day}`);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

export type DateStyle =
  | 'iso'
  | 'dmy-slash'
  | 'mdy-slash'
  | 'dmy-dot'
  | 'arabic-month-name'
  | 'english-month-name'
  | 'hijri-arabic'
  | 'hijri-numeric';

/**
 * Render a canonical ISO date in one of the styles the corpus prints.
 *
 * `mdy-slash` is included because month-day ambiguity is a real failure mode:
 * `03/04/2026` is two different dates depending on convention, and a model
 * that resolves it by guessing will be right about half the time. The style is
 * recorded per document so the slice can be reported separately rather than
 * polluting the overall date accuracy with an ambiguity our own generator
 * created.
 */
export function renderDate(iso: string, style: DateStyle): string {
  const [y = '', mo = '', d = ''] = iso.split('-');
  const monthIndex = Number(mo) - 1;
  switch (style) {
    case 'iso':
      return iso;
    case 'dmy-slash':
      return `${d}/${mo}/${y}`;
    case 'mdy-slash':
      return `${mo}/${d}/${y}`;
    case 'dmy-dot':
      return `${d}.${mo}.${y}`;
    case 'arabic-month-name':
      return `${Number(d)} ${ARABIC_GREGORIAN_MONTHS[monthIndex] ?? mo} ${y}`;
    case 'english-month-name':
      return `${Number(d)} ${ENGLISH_MONTHS[monthIndex] ?? mo} ${y}`;
    case 'hijri-arabic': {
      const h = gregorianIsoToHijri(iso);
      return `${h.day} ${HIJRI_MONTHS[h.month - 1] ?? h.month} ${h.year} هـ`;
    }
    case 'hijri-numeric': {
      const h = gregorianIsoToHijri(iso);
      return `${String(h.day).padStart(2, '0')}/${String(h.month).padStart(2, '0')}/${h.year} هـ`;
    }
  }
}

/** Styles that do not identify a calendar unambiguously from the string alone. */
export const AMBIGUOUS_DATE_STYLES: readonly DateStyle[] = ['dmy-slash', 'mdy-slash', 'dmy-dot'];

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/**
 * What a twenty-minute implementation accepts: an ISO date, or nothing.
 *
 * Used by v0 and v1. Everything else the corpus prints — slash forms, Arabic
 * month names, Hijri — fails to parse here and is scored as wrong. That is the
 * point: it is the gap v2 closes, and the size of the gap is the measurement.
 */
export function parseDateNaive(input: string): string | null {
  const s = input.trim();
  return isValidIsoDate(s) ? s : null;
}

/**
 * The Hijri era marker, as printed and as it survives normalisation.
 *
 * The marker is `هـ` — ha followed by **tatweel** (U+0640). The locale chain
 * strips tatweel, correctly, because it is a pure justification glyph inside
 * words. That leaves a bare `ه`, so matching only the two-character form would
 * read every normalised Hijri date as Gregorian and resolve it to a year in
 * the fifteenth century. Both forms are accepted, but only as a standalone
 * token: `ه` is an ordinary letter and matching it anywhere would strip
 * letters out of month names.
 */
const HIJRI_MARKER_PATTERN = '(?:^|\\s)\u0647\u0640?(?=\\s|$)|\u0647\u062c\u0631\u064a|\\bAH\\b';
/** Separate instances: a `g`-flagged regex carries `lastIndex` across `test` calls. */
const HIJRI_MARKER_TEST_RE = new RegExp(HIJRI_MARKER_PATTERN, 'u');
const HIJRI_MARKER_RE = new RegExp(HIJRI_MARKER_PATTERN, 'gu');

export interface LocaleDateParseOptions {
  /**
   * Which order to assume for an all-numeric ambiguous date. Declared per
   * document by the generator rather than guessed, so the parser is never
   * credited or blamed for a coin flip.
   */
  numericOrder?: 'dmy' | 'mdy';
}

/**
 * Resolve any style the corpus prints to a canonical ISO Gregorian date.
 *
 * The input is expected to have been through the locale numeric chain already,
 * so digits are Western. This function does not convert digits itself —
 * keeping that in the chain means the digit conversion is one named,
 * separately testable step rather than being buried in a date parser.
 */
export function parseDateLocale(
  input: string,
  options: LocaleDateParseOptions = {},
): string | null {
  const s = input.trim().replace(/\s+/gu, ' ');
  if (s === '') return null;

  if (isValidIsoDate(s)) return s;

  const isHijri = HIJRI_MARKER_TEST_RE.test(s);
  const stripped = s.replace(HIJRI_MARKER_RE, ' ').replace(/\s+/gu, ' ').trim();

  // Numeric forms: d/m/y, m/d/y, d.m.y, d-m-y.
  const numeric = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})$/u.exec(stripped);
  if (numeric !== null) {
    const a = Number(numeric[1]);
    const b = Number(numeric[2]);
    const c = Number(numeric[3]);
    // A four-digit leading field can only be a year.
    if (String(numeric[1]).length === 4) {
      return finish({ year: a, month: b, day: c }, isHijri);
    }
    const order = options.numericOrder ?? 'dmy';
    const day = order === 'dmy' ? a : b;
    const month = order === 'dmy' ? b : a;
    return finish({ year: c, month, day }, isHijri);
  }

  // Month-name forms, either calendar, either language.
  const named = /^(\d{1,2})\s+(.+?)\s+(\d{3,4})$/u.exec(stripped);
  if (named !== null) {
    const day = Number(named[1]);
    const name = (named[2] ?? '').trim();
    const year = Number(named[3]);

    const hijriIndex = HIJRI_MONTHS.findIndex((m) => monthNameMatches(m, name));
    if (hijriIndex >= 0) return finish({ year, month: hijriIndex + 1, day }, true);

    const arabicIndex = ARABIC_GREGORIAN_MONTHS.findIndex((m) => monthNameMatches(m, name));
    if (arabicIndex >= 0) return finish({ year, month: arabicIndex + 1, day }, false);

    const englishIndex = ENGLISH_MONTHS.findIndex(
      (m) =>
        m.toLowerCase() === name.toLowerCase() ||
        m.slice(0, 3).toLowerCase() === name.slice(0, 3).toLowerCase(),
    );
    if (englishIndex >= 0) return finish({ year, month: englishIndex + 1, day }, false);
  }

  return null;
}

/**
 * Compare Arabic month names after folding the variants the locale text chain
 * folds, so `ربيع الآخر` still matches when a model returns `ربيع الاخر`.
 */
function monthNameMatches(canonical: string, candidate: string): boolean {
  const fold = (s: string) =>
    s
      .replace(/[آأإٱ]/gu, 'ا')
      .replace(/ى/gu, 'ي')
      .replace(/ة/gu, 'ه')
      .replace(/ـ/gu, '')
      .replace(/\s+/gu, ' ')
      .trim();
  return fold(canonical) === fold(candidate);
}

function finish(parts: HijriDate, isHijri: boolean): string | null {
  if (parts.month < 1 || parts.month > 12 || parts.day < 1 || parts.day > 31) return null;
  if (isHijri) {
    try {
      return hijriToGregorianIso(parts);
    } catch {
      return null;
    }
  }
  const iso = toIsoDate(parts.year, parts.month, parts.day);
  return isValidIsoDate(iso) ? iso : null;
}
