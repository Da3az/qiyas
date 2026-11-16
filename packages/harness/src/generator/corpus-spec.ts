import type { Currency, DateStyle, FeeLabel, NarrationMode } from '@qiyas/schema';

/**
 * The frozen corpus specification.
 *
 * **Every distribution in this file was fixed before any baseline ran.** That
 * is the whole point of writing them down here instead of scattering magic
 * numbers through the generator. Tuning difficulty until the baseline fails is
 * test-set tuning, and it would make every downstream figure a number we
 * selected rather than measured — the accuracy column would then describe our
 * choice of difficulty, not the model.
 *
 * The file is hashed into the corpus manifest, so a change to any weight here
 * changes the corpus hash, which changes every evidence file's provenance
 * header. A silent re-tune is not possible.
 */

export const CORPUS_SEED = 20_261_116;

/** 200 documents, roughly half Arabic, difficulty-tagged for slicing. */
export const CORPUS_SIZE = 200;

export type Language = 'ar' | 'en';

/**
 * Language mix. An even split, so the Arabic slice and the English slice have
 * comparable n and neither interval is much wider than the other.
 */
export const LANGUAGE_WEIGHTS: Readonly<Record<Language, number>> = {
  ar: 0.5,
  en: 0.5,
};

/**
 * Narration is deliberately bimodal, and the mix is a declared corpus
 * parameter rather than an implementation detail.
 *
 * Real narration on a transfer receipt is short and semi-closed — a purpose
 * code, a one-line reason — so a fully realistic generator would leave the
 * judge phase scoring a trivial fraction of the measurement and make it
 * vestigial. Long free-form narration everywhere would give the judge plenty
 * to do but sacrifice realism.
 *
 * Bimodal keeps both. The consequence is that **the judge's denominator is the
 * free-text subset only**, so it is reported with its own n and its own, much
 * wider, interval rather than being folded into the headline number.
 */
export const NARRATION_MODE_WEIGHTS: Readonly<Record<NarrationMode, number>> = {
  purpose_code: 0.6,
  free_text: 0.4,
};

/** Expected free-text subset size, for the judge's reported n. */
export const EXPECTED_FREE_TEXT_N = Math.round(CORPUS_SIZE * NARRATION_MODE_WEIGHTS.free_text);

/**
 * Currency mix.
 *
 * SAR dominates but does not monopolise, which matters for two separate
 * reasons. VAT applies only to SAR documents, so the VAT arithmetic check has
 * a real applicable subset and a real not-applicable subset. And a
 * majority-class predictor gets the modal currency right about 45% of the time
 * rather than 100%, so the control row measures something.
 */
export const CURRENCY_WEIGHTS: Readonly<Record<Currency, number>> = {
  SAR: 0.45,
  AED: 0.13,
  USD: 0.14,
  EUR: 0.09,
  GBP: 0.06,
  KWD: 0.08,
  JPY: 0.05,
};

/**
 * Templates, four per language, visually distinct in layout rather than only
 * in colour: a two-column slip, a single-column statement, a boxed table, and
 * a compact mobile-app receipt.
 */
export const TEMPLATE_IDS = {
  ar: ['ar-slip', 'ar-statement', 'ar-boxed', 'ar-mobile'],
  en: ['en-slip', 'en-statement', 'en-boxed', 'en-mobile'],
} as const satisfies Record<Language, readonly string[]>;

export type TemplateId = (typeof TEMPLATE_IDS)[Language][number];

/**
 * Digit script within Arabic documents.
 *
 * Only Arabic-Indic U+0660-0669 is ever emitted. Extended Arabic-Indic
 * U+06F0-06F9 is Persian and Urdu; generating it would inflate the measured
 * gain from the locale fix with a script Arabic financial documents do not use.
 */
export const ARABIC_DIGIT_SCRIPT_WEIGHTS = {
  'arabic-indic': 0.6,
  western: 0.4,
} as const;

export type DigitScript = keyof typeof ARABIC_DIGIT_SCRIPT_WEIGHTS;

/**
 * Date styles, per language.
 *
 * Hijri appears on 30% of Arabic documents, which is the single most
 * Arabic-specific parsing demand in the corpus. `mdy-slash` appears only on
 * English documents and is tagged as ambiguous, so the slice can be reported
 * separately rather than folding a coin flip into overall date accuracy.
 */
export const DATE_STYLE_WEIGHTS: Readonly<Record<Language, Readonly<Record<string, number>>>> = {
  ar: {
    'dmy-slash': 0.3,
    'arabic-month-name': 0.25,
    'hijri-arabic': 0.2,
    'hijri-numeric': 0.1,
    iso: 0.15,
  },
  en: {
    iso: 0.3,
    'dmy-slash': 0.25,
    'english-month-name': 0.25,
    'mdy-slash': 0.12,
    'dmy-dot': 0.08,
  },
};

export const AR_DATE_STYLES = Object.keys(DATE_STYLE_WEIGHTS.ar) as DateStyle[];
export const EN_DATE_STYLES = Object.keys(DATE_STYLE_WEIGHTS.en) as DateStyle[];

/**
 * Probability each optional field is printed.
 *
 * These create the omission and fabrication surface. Without them, no field
 * would ever be legitimately absent, every non-null answer would be either
 * right or a misread, and the hallucination column would be structurally
 * empty — which would make it look like a solved problem rather than an
 * unmeasured one.
 */
export const OPTIONAL_FIELD_PRESENCE = {
  senderAccount: 0.8,
  beneficiaryAccount: 0.75,
  narration: 0.85,
  /** Whether the document prints a total-fees line, as opposed to only the lines. */
  totalFeesLine: 0.8,
} as const;

/** Probability each non-mandatory fee line appears. `transfer_fee` is always present. */
export const FEE_LINE_PRESENCE: Readonly<Partial<Record<FeeLabel, number>>> = {
  swift_fee: 0.35,
  correspondent_fee: 0.2,
};

/**
 * Fee menus, in integer minor units of each currency.
 *
 * Small and discrete, which is realistic — a bank's fee schedule is a short
 * list, not a continuum — and which has a consequence the harness must
 * account for rather than hide: **a predictor that ignores the document
 * entirely and emits the modal fee scores well on these fields.** That is
 * exactly what the majority-class baseline row quantifies, and it is why that
 * row exists.
 */
export const FEE_MENUS: Readonly<
  Record<
    Currency,
    Readonly<Record<'transfer_fee' | 'swift_fee' | 'correspondent_fee', readonly number[]>>
  >
> = {
  SAR: {
    transfer_fee: [1_000, 1_500, 2_500, 3_500],
    swift_fee: [2_500, 5_000],
    correspondent_fee: [7_500, 10_000],
  },
  AED: {
    transfer_fee: [1_000, 1_500, 2_600],
    swift_fee: [2_600, 5_200],
    correspondent_fee: [7_800],
  },
  USD: {
    transfer_fee: [300, 500, 1_000],
    swift_fee: [1_500, 2_500],
    correspondent_fee: [2_000, 3_000],
  },
  EUR: { transfer_fee: [300, 500, 900], swift_fee: [1_200, 2_000], correspondent_fee: [1_800] },
  GBP: { transfer_fee: [250, 400, 800], swift_fee: [1_000, 1_800], correspondent_fee: [1_500] },
  // Three decimal places, so these are 1.000 / 1.500 / 2.500 KWD.
  KWD: { transfer_fee: [1_000, 1_500, 2_500], swift_fee: [3_000], correspondent_fee: [5_000] },
  // Zero decimal places, so these are whole yen.
  JPY: { transfer_fee: [500, 800, 1_500], swift_fee: [2_000], correspondent_fee: [3_000] },
};

/**
 * Transfer amount range per currency, in minor units, sampled log-uniformly.
 *
 * Log-uniform rather than uniform so the corpus contains short amounts and
 * long ones in comparable numbers. A uniform sample over a wide range is
 * almost entirely large values, and digit-count is plausibly the variable that
 * matters for a misread.
 */
export const AMOUNT_RANGE_MINOR: Readonly<Record<Currency, readonly [number, number]>> = {
  SAR: [5_000, 50_000_000],
  AED: [5_000, 40_000_000],
  USD: [1_000, 10_000_000],
  EUR: [1_000, 9_000_000],
  GBP: [1_000, 8_000_000],
  KWD: [10_000, 30_000_000],
  JPY: [1_000, 20_000_000],
};

/** Value dates are drawn from this closed window, so the corpus never ages. */
export const VALUE_DATE_WINDOW = { fromIso: '2026-01-02', toIso: '2026-11-15' } as const;

// ---------------------------------------------------------------------------
// Degradation
// ---------------------------------------------------------------------------

export type DifficultyTag = 'clean' | 'light' | 'moderate' | 'heavy';

export const DIFFICULTY_TAGS: readonly DifficultyTag[] = ['clean', 'light', 'moderate', 'heavy'];

/**
 * **The degradation distribution, frozen before the baseline ran.**
 *
 * If the baseline scores well on this, that number gets published. Adjusting
 * these weights after seeing a result is test-set tuning by another name.
 *
 * Note what is *not* here: rotation. Image skew is a documented trigger for
 * digit corruption in vision models — wrong or extra digits in exactly the
 * reference and amount fields this project measures, vanishing when the image
 * is aligned. Bundling it into a difficulty level would hide that finding
 * inside a composite, so it is swept on its own axis below. It also makes
 * deskew-before-sending a legitimate extra intervention row at zero model cost.
 */
export const DIFFICULTY_WEIGHTS: Readonly<Record<DifficultyTag, number>> = {
  clean: 0.25,
  light: 0.3,
  moderate: 0.3,
  heavy: 0.15,
};

/**
 * What each difficulty level actually does, with declared parameters.
 *
 * Deliberately not randomised beyond the level choice: a level whose
 * parameters also vary per document would make "moderate" mean a different
 * thing on different documents, and the slice would stop being a slice.
 */
export interface DegradationRecipe {
  tag: DifficultyTag;
  grayscale: boolean;
  /** Gaussian blur sigma, or null for none. */
  blurSigma: number | null;
  /** JPEG quality, or null to keep the lossless PNG. */
  jpegQuality: number | null;
  /** Linear contrast multiplier and offset applied before encoding. */
  linear: { multiplier: number; offset: number } | null;
  /** Opacity of the composited noise layer, or null for none. */
  noiseOpacity: number | null;
}

export const DEGRADATION_RECIPES: Readonly<Record<DifficultyTag, DegradationRecipe>> = {
  clean: {
    tag: 'clean',
    grayscale: false,
    blurSigma: null,
    jpegQuality: null,
    linear: null,
    noiseOpacity: null,
  },
  light: {
    tag: 'light',
    grayscale: false,
    blurSigma: null,
    jpegQuality: 85,
    linear: { multiplier: 1.03, offset: -3 },
    noiseOpacity: null,
  },
  moderate: {
    tag: 'moderate',
    grayscale: true,
    blurSigma: 0.5,
    jpegQuality: 65,
    linear: { multiplier: 1.08, offset: -8 },
    noiseOpacity: 0.05,
  },
  heavy: {
    tag: 'heavy',
    grayscale: true,
    blurSigma: 1.1,
    jpegQuality: 40,
    linear: { multiplier: 1.15, offset: -16 },
    noiseOpacity: 0.12,
  },
};

/**
 * The documents used for the swept-axis curves.
 *
 * A fixed, seeded subset rather than the whole corpus, because each axis
 * multiplies the number of renderings and therefore the number of model calls.
 * Holding the subset fixed across axes means the two curves are comparable.
 */
export const SWEEP_SUBSET_SIZE = 40;

/**
 * JPEG-quality sweep.
 *
 * Publishing an accuracy-versus-degradation curve is immune to the
 * difficulty-tuning charge in a way that a single operating point is not, and
 * it is a stronger artifact.
 */
export const JPEG_QUALITY_SWEEP: readonly number[] = [95, 80, 65, 50, 35, 25];

/**
 * Rotation sweep, in degrees, as its own independent axis.
 *
 * Small angles on purpose: the reported failure mode appears at the kind of
 * skew a photographed or hastily scanned page actually has, not at 45 degrees.
 */
export const ROTATION_SWEEP_DEGREES: readonly number[] = [0, 1, 2, 5, 10];

/**
 * Artifacts the pipeline **cannot** simulate, named here so the limitation is
 * part of the specification rather than a discovery.
 *
 * The image library is libvips-based. Grayscale, rotation, JPEG quality and
 * linear contrast are primitives. Gaussian noise is not: it is approximated by
 * compositing a noise layer, which is a blend-mode approximation rather than
 * true additive per-pixel noise. Perspective, keystone and page-curl warp are
 * not achievable at all — and those are the characteristic artifacts of
 * photographing a document, which is precisely why the holdout set is
 * photographs rather than more synthetic degradation.
 */
export const NOT_SIMULATED: readonly string[] = [
  'perspective and keystone distortion (no perspective transform available)',
  'page curl and non-planar paper',
  'true additive per-pixel sensor noise (approximated by a composited noise layer)',
  'lens blur that varies across the frame',
  'specular highlights and directional shadows from a point light source',
  'print halftoning and toner speckle',
  'ink bleed and paper show-through',
];
