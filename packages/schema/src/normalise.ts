/**
 * Named, individually testable normalisation steps.
 *
 * Every character in this file is written as a `\u` escape on purpose. Half of
 * what is handled here is invisible when rendered — bidi controls, tatweel,
 * combining marks — so a literal would make the source unreviewable and would
 * not survive a copy-paste through an editor or a diff viewer.
 *
 * Two things about where these are used matter more than the steps themselves:
 *
 * 1. **These run on the model's output inside an extractor version, not inside
 *    the scorer.** The scorer's comparators are identical for every row of the
 *    results table; if the scorer normalised, then "v2 adds Arabic
 *    normalisation" would be unmeasurable, because v0's output would already
 *    have been silently repaired before it was compared.
 *
 * 2. **No comparator may strip characters it does not understand.** A numeric
 *    comparator that drops every non-ASCII digit turns a wrong amount into a
 *    perfect match: comparing `"0.5"` against `"١٢٥٠.50"`
 *    by first deleting the Arabic-Indic digits leaves `".50"` on one side and
 *    scores it as agreement. An unparseable value must be an outcome, never a
 *    silent repair. There is a regression test for exactly that shape.
 */

// ---------------------------------------------------------------------------
// Character ranges, named so the code reads as the specification.
// ---------------------------------------------------------------------------

/**
 * Extended Arabic-Indic digits U+06F0–U+06F9 are *Persian and Urdu*, not
 * Arabic. They are named here so the omission is deliberate and visible: the
 * generator never emits them and no step converts them, because including
 * them would inflate the measured gain from the locale fix with an artifact of
 * our own corpus rather than a property of the model.
 */
export const EXTENDED_ARABIC_INDIC_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/** U+066B ARABIC DECIMAL SEPARATOR. */
export const ARABIC_DECIMAL_SEPARATOR = '٫';
/** U+066C ARABIC THOUSANDS SEPARATOR. */
export const ARABIC_THOUSANDS_SEPARATOR = '٬';

/**
 * Bidirectional formatting characters.
 *
 * The mechanism, stated rather than hand-waved: Arabic-Indic digits carry bidi
 * class **AN** (Arabic Number) while European digits carry **EN** (European
 * Number). Both are *weak* types, so their resolved direction depends on the
 * surrounding strong characters. In a string mixing Latin, Arabic and numerals
 * — an IBAN, a reference number, an amount beside a currency code — weak
 * directionality is precisely what produces reversed digit runs, and the
 * reversal can be baked into extracted text rather than being purely
 * presentational.
 *
 * U+FEFF is excluded on purpose: it is the byte-order mark / zero-width
 * no-break space, not a bidi control. Stripping it here would conflate two
 * unrelated problems.
 */
export const BIDI_CONTROLS = [
  '‎', // LEFT-TO-RIGHT MARK
  '‏', // RIGHT-TO-LEFT MARK
  '‪', // LEFT-TO-RIGHT EMBEDDING
  '‫', // RIGHT-TO-LEFT EMBEDDING
  '‬', // POP DIRECTIONAL FORMATTING
  '‭', // LEFT-TO-RIGHT OVERRIDE
  '‮', // RIGHT-TO-LEFT OVERRIDE
  '⁦', // LEFT-TO-RIGHT ISOLATE
  '⁧', // RIGHT-TO-LEFT ISOLATE
  '⁨', // FIRST STRONG ISOLATE
  '⁩', // POP DIRECTIONAL ISOLATE
] as const;

const BIDI_CONTROL_RE = /[‎‏‪-‮⁦-⁩]/gu;

/** U+0640 ARABIC TATWEEL (kashida) — a pure justification glyph. */
const TATWEEL_RE = /ـ/gu;

/**
 * Arabic combining marks: honorific signs U+0610–U+061A, harakat / shadda /
 * sukun U+064B–U+0652, madda and hamza marks U+0653–U+065F, superscript alef
 * U+0670, and Quranic annotation marks U+06D6–U+06ED.
 */
const ARABIC_DIACRITICS_RE = /[ؐ-ًؚ-ٰٟۖ-ۭ]/gu;

/**
 * Arabic Presentation Forms-A (U+FB50–U+FDFF) and Forms-B (U+FE70–U+FEFE).
 *
 * An OCR or PDF text-extraction path routinely emits these contextual glyph
 * forms instead of base letters, which fails every exact-match comparison even
 * though the rendered text is visually identical.
 *
 * NFKC is applied **scoped to these two ranges** rather than to the whole
 * string, for two reasons. A global NFKC also rewrites unrelated compatibility
 * characters — superscripts, Latin ligatures, full-width forms — which have
 * nothing to do with Arabic and would make the step's effect unattributable.
 * And the lam-alef forms expand from one code point to two, shifting every
 * character offset after them; scoping keeps that visible.
 *
 * The upper bound is U+FEFE, not U+FEFF, to leave the byte-order mark alone.
 */
const PRESENTATION_FORMS_RE = /[ﭐ-﷿ﹰ-﻾]/gu;

/** Alef with madda above, hamza above, hamza below, and alef wasla. */
const ALEF_VARIANTS_RE = /[آأإٱ]/gu;
const PLAIN_ALEF = 'ا';

/** U+0649 ALEF MAKSURA. */
const ALEF_MAQSURA_RE = /ى/gu;
const YA = 'ي';

/** U+0629 TEH MARBUTA. */
const TA_MARBUTA_RE = /ة/gu;
const HA = 'ه';

/** U+0624 WAW WITH HAMZA ABOVE, U+0626 YEH WITH HAMZA ABOVE. */
const WAW_HAMZA_RE = /ؤ/gu;
const WAW = 'و';
const YA_HAMZA_RE = /ئ/gu;

/** Arabic-Indic digits U+0660–U+0669. */
const ARABIC_INDIC_DIGIT_RE = /[٠-٩]/gu;
const ARABIC_INDIC_ZERO = 0x0660;

/**
 * Western grouping separators: comma, ASCII space, U+00A0 no-break space,
 * U+202F narrow no-break space, U+2009 thin space, and the apostrophe used as
 * a group separator in some locales.
 *
 * Built from an escaped pattern string rather than a literal character class:
 * four of the six members are invisible whitespace, and a literal would be
 * unreviewable in a diff.
 */
const GROUPING_SEPARATOR_RE = new RegExp("[,\\u0020\\u00A0\\u202F\\u2009']", 'gu');

// ---------------------------------------------------------------------------
// Steps. Each is a pure string -> string function with a stable name.
// ---------------------------------------------------------------------------

export const STEPS = {
  trim: (s: string) => s.trim(),

  collapseWhitespace: (s: string) => s.replace(/\s+/gu, ' '),

  /** Full Unicode NFKC. For fields where character-offset stability is moot. */
  nfkc: (s: string) => s.normalize('NFKC'),

  /** NFKC folded over the two Arabic presentation-form blocks only. */
  arabicPresentationForms: (s: string) =>
    s.replace(PRESENTATION_FORMS_RE, (ch) => ch.normalize('NFKC')),

  stripBidiControls: (s: string) => s.replace(BIDI_CONTROL_RE, ''),

  stripTatweel: (s: string) => s.replace(TATWEEL_RE, ''),

  stripArabicDiacritics: (s: string) => s.replace(ARABIC_DIACRITICS_RE, ''),

  foldAlefVariants: (s: string) => s.replace(ALEF_VARIANTS_RE, PLAIN_ALEF),

  foldAlefMaqsura: (s: string) => s.replace(ALEF_MAQSURA_RE, YA),

  foldTaMarbuta: (s: string) => s.replace(TA_MARBUTA_RE, HA),

  foldHamzaCarriers: (s: string) => s.replace(WAW_HAMZA_RE, WAW).replace(YA_HAMZA_RE, YA),

  /** Arabic-Indic digits to Western. Extended (Persian/Urdu) digits untouched. */
  arabicIndicDigitsToWestern: (s: string) =>
    s.replace(ARABIC_INDIC_DIGIT_RE, (ch) => String(ch.codePointAt(0)! - ARABIC_INDIC_ZERO)),

  /**
   * Arabic decimal and thousands separators to their Western equivalents.
   *
   * On a financial document this is the higher-risk parse than the digits
   * themselves: reading U+066C as a decimal point moves the amount by three
   * orders of magnitude, and the result still looks like a plausible number.
   */
  arabicSeparatorsToWestern: (s: string) =>
    s.split(ARABIC_DECIMAL_SEPARATOR).join('.').split(ARABIC_THOUSANDS_SEPARATOR).join(','),

  /** Remove Western grouping separators. Run only after separator mapping. */
  stripGroupingSeparators: (s: string) => s.replace(GROUPING_SEPARATOR_RE, ''),

  /** Remove ASCII whitespace and hyphens. For IBANs and reference numbers. */
  stripSpacesAndHyphens: (s: string) => s.replace(/[\s-]/gu, ''),

  upperCase: (s: string) => s.toUpperCase(),

  lowerCase: (s: string) => s.toLowerCase(),
} as const satisfies Record<string, (s: string) => string>;

export type StepName = keyof typeof STEPS;

export const STEP_NAMES = Object.keys(STEPS) as readonly StepName[];

/** Apply named steps in order. The chain is data, so it can be hashed. */
export function applyChain(input: string, chain: readonly StepName[]): string {
  let out = input;
  for (const name of chain) out = STEPS[name](out);
  return out;
}

// ---------------------------------------------------------------------------
// Composed chains.
// ---------------------------------------------------------------------------

/**
 * What a competent twenty-minute implementation does: trim the string and move
 * on. Used by v0 and v1 so the locale work in v2 has a real baseline to beat.
 */
export const NAIVE_TEXT_CHAIN: readonly StepName[] = ['trim', 'collapseWhitespace'];

export const NAIVE_NUMERIC_CHAIN: readonly StepName[] = ['trim', 'stripGroupingSeparators'];

export const NAIVE_IDENTIFIER_CHAIN: readonly StepName[] = [
  'trim',
  'stripSpacesAndHyphens',
  'upperCase',
];

/** The v2 chain for free-form Arabic or Latin prose and names. */
export const LOCALE_TEXT_CHAIN: readonly StepName[] = [
  'arabicPresentationForms',
  'stripBidiControls',
  'stripTatweel',
  'stripArabicDiacritics',
  'foldAlefVariants',
  'foldAlefMaqsura',
  'foldTaMarbuta',
  'foldHamzaCarriers',
  'trim',
  'collapseWhitespace',
];

/**
 * The v2 chain for amounts. Order is load-bearing: separators must be mapped
 * to Western forms *before* grouping separators are stripped, or U+066C
 * survives into the parser; and digits must be converted first, so a
 * mixed-script amount collapses to one script before anything is removed.
 */
export const LOCALE_NUMERIC_CHAIN: readonly StepName[] = [
  'stripBidiControls',
  'arabicIndicDigitsToWestern',
  'arabicSeparatorsToWestern',
  'stripGroupingSeparators',
  'trim',
];

/**
 * The v2 chain for dates, which are **not** numbers.
 *
 * Dates get their own chain because the numeric chain strips ASCII spaces as
 * grouping separators, and that destroys every month-name form: `25 رمضان 1447`
 * becomes `25رمضان1447`, which no parser can read. The first version of this
 * code routed dates through the numeric chain and silently scored every
 * Arabic-month and Hijri date as wrong — a bug that would have looked exactly
 * like the model failing on Arabic dates.
 *
 * Digits are still converted, because the date parser expects Western digits
 * and keeping that as one named step means it is separately testable.
 */
export const LOCALE_DATE_CHAIN: readonly StepName[] = [
  'stripBidiControls',
  'arabicIndicDigitsToWestern',
  'arabicPresentationForms',
  'stripTatweel',
  'stripArabicDiacritics',
  'trim',
  'collapseWhitespace',
];

/** What a twenty-minute implementation does to a date: nothing. */
export const NAIVE_DATE_CHAIN: readonly StepName[] = ['trim', 'collapseWhitespace'];

/** The v2 chain for IBANs, account numbers and reference codes. */
export const LOCALE_IDENTIFIER_CHAIN: readonly StepName[] = [
  'arabicPresentationForms',
  'stripBidiControls',
  'arabicIndicDigitsToWestern',
  'stripTatweel',
  'stripSpacesAndHyphens',
  'upperCase',
  'trim',
];
