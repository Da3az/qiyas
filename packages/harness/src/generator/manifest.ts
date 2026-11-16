import type { BoundingBox, BoxableField, FeeLabel } from '@qiyas/schema';
import {
  ARABIC_DIGIT_SCRIPT_WEIGHTS,
  CORPUS_SEED,
  CORPUS_SIZE,
  CURRENCY_WEIGHTS,
  DATE_STYLE_WEIGHTS,
  DEGRADATION_RECIPES,
  DIFFICULTY_WEIGHTS,
  FEE_LINE_PRESENCE,
  FEE_MENUS,
  JPEG_QUALITY_SWEEP,
  LANGUAGE_WEIGHTS,
  NARRATION_MODE_WEIGHTS,
  OPTIONAL_FIELD_PRESENCE,
  ROTATION_SWEEP_DEGREES,
  SWEEP_SUBSET_SIZE,
  TEMPLATE_IDS,
  VALUE_DATE_WINDOW,
  type DifficultyTag,
  type Language,
  type TemplateId,
} from './corpus-spec.ts';
import { TEMPLATE_FONTS, TEMPLATE_WIDTHS } from './templates.ts';
import { DEVICE_SCALE_FACTOR } from './render.ts';
import { hashValue } from '../hash.ts';
import type { FontStamp } from './fonts.ts';
import type { DocumentSpec, GroundTruth } from './record.ts';

/**
 * The corpus manifest: a content-addressed description of the committed
 * artifact.
 *
 * **A seed fixes the JSON but not the pixels.** The rendered page depends on
 * the Chromium build, the font binaries, HarfBuzz and fontconfig, so a CI job
 * that regenerated the corpus on every run would show accuracy deltas on a
 * no-op change and the regression gate would flap for reasons that have
 * nothing to do with the model.
 *
 * So the split is: the browser-dependent output — the clean rendered PNG — is
 * **committed**, and regeneration happens only inside a digest-pinned
 * container. Everything downstream of it is **derived** deterministically by
 * the image library and verified against the hashes recorded here, so an
 * upgrade that changes the encoder's output fails `corpus:verify` instead of
 * moving a published number.
 */

export const MANIFEST_VERSION = 1;

/**
 * Bumped by hand whenever the generator's *logic* changes in a way that moves
 * records, independently of the frozen specification constants. A changed spec
 * already changes `specHash`; this covers changes to how the spec is consumed.
 */
export const GENERATOR_VERSION = 1;

export interface DocumentEntry {
  id: string;
  index: number;
  seed: number;
  language: Language;
  templateId: TemplateId;
  difficulty: DifficultyTag;
  currency: string;
  digitScript: string;
  dateStyle: string;
  narrationMode: string;
  /** sha256 of the canonical record JSON (spec + truth + boxes). */
  recordSha256: string;
  /** sha256 of the committed clean render. */
  cleanPngSha256: string;
  cleanPngBytes: number;
  /** sha256 of the derived, difficulty-degraded image actually sent to a model. */
  degradedSha256: string;
  degradedFormat: 'png' | 'jpeg';
  degradedBytes: number;
  widthPx: number;
  heightPx: number;
}

export interface SweepEntry {
  documentId: string;
  /** JPEG quality, or rotation in degrees. */
  value: number;
  sha256: string;
  bytes: number;
}

export interface ToolchainStamp {
  node: string;
  icu: string;
  chromium: string;
  sharp: string;
  libvips: string;
  /** The font face each template asked for, so a substitution is visible. */
  fonts: Readonly<Record<string, string>>;
  /**
   * The font *binaries* fontconfig resolved, hashed.
   *
   * Stronger than pinning a package version, and portable: it identifies the
   * exact glyph outlines independently of which package manager delivered
   * them. A package can bump its version without touching an Arabic face, and
   * two distributions can ship the same file under different package names —
   * neither should move the corpus, and with this stamp neither does.
   */
  fontFiles: readonly FontStamp[];
  deviceScaleFactor: number;
}

export interface CorpusManifest {
  manifestVersion: number;
  generatorVersion: number;
  corpusSeed: number;
  size: number;
  /** Hash of every frozen constant in the corpus specification. */
  specHash: string;
  toolchain: ToolchainStamp;
  documents: DocumentEntry[];
  sweeps: {
    subsetDocumentIds: string[];
    jpegQuality: SweepEntry[];
    rotationDegrees: SweepEntry[];
  };
  /**
   * Hash over the document entries. This is the `corpusHash` stamped into
   * every evidence file's provenance header.
   */
  corpusHash: string;
}

/** The committed per-document record: specification, ground truth, and boxes. */
export interface DocumentRecord {
  spec: DocumentSpec;
  truth: GroundTruth;
  boxes: Partial<Record<BoxableField, BoundingBox>>;
  feeBoxes: Partial<Record<FeeLabel, BoundingBox>>;
  cssWidth: number;
  cssHeight: number;
}

/**
 * Hash of the frozen corpus specification.
 *
 * Every weight, menu and recipe goes in. Changing any of them — re-tuning the
 * degradation mix after seeing a baseline result, say — changes this hash,
 * which changes the corpus hash, which changes every evidence file's
 * provenance header. A silent re-tune is not possible.
 */
export function computeSpecHash(): string {
  return hashValue({
    corpusSeed: CORPUS_SEED,
    corpusSize: CORPUS_SIZE,
    languageWeights: LANGUAGE_WEIGHTS,
    narrationModeWeights: NARRATION_MODE_WEIGHTS,
    currencyWeights: CURRENCY_WEIGHTS,
    templateIds: TEMPLATE_IDS,
    templateWidths: TEMPLATE_WIDTHS,
    templateFonts: TEMPLATE_FONTS,
    arabicDigitScriptWeights: ARABIC_DIGIT_SCRIPT_WEIGHTS,
    dateStyleWeights: DATE_STYLE_WEIGHTS,
    optionalFieldPresence: OPTIONAL_FIELD_PRESENCE,
    feeLinePresence: FEE_LINE_PRESENCE,
    feeMenus: FEE_MENUS,
    valueDateWindow: VALUE_DATE_WINDOW,
    difficultyWeights: DIFFICULTY_WEIGHTS,
    degradationRecipes: DEGRADATION_RECIPES,
    sweepSubsetSize: SWEEP_SUBSET_SIZE,
    jpegQualitySweep: JPEG_QUALITY_SWEEP,
    rotationSweepDegrees: ROTATION_SWEEP_DEGREES,
    deviceScaleFactor: DEVICE_SCALE_FACTOR,
    generatorVersion: GENERATOR_VERSION,
  });
}

/**
 * Hash over the document entries only.
 *
 * Deliberately excludes the toolchain stamp. The stamp is recorded so a reader
 * can see which Chromium and which fonts produced the committed pixels, but
 * including it in the hash would change the corpus identity on a Node patch
 * release that touched nothing visible — and the whole point of the hash is
 * that it changes when the corpus changes.
 */
export function computeCorpusHash(documents: readonly DocumentEntry[]): string {
  return hashValue(documents);
}
