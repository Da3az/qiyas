import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import sharp from 'sharp';
import { canonicalJson } from '@qiyas/schema';
import { CORPUS_DIR } from '../paths.ts';
import { sha256Hex, hashValue } from '../hash.ts';
import {
  CORPUS_SEED,
  CORPUS_SIZE,
  JPEG_QUALITY_SWEEP,
  ROTATION_SWEEP_DEGREES,
  SWEEP_SUBSET_SIZE,
} from './corpus-spec.ts';
import { degrade, degradeJpegQuality, degradeRotation } from './degrade.ts';
import {
  computeCorpusHash,
  computeSpecHash,
  GENERATOR_VERSION,
  MANIFEST_VERSION,
  type CorpusManifest,
  type DocumentEntry,
  type DocumentRecord,
  type SweepEntry,
  type ToolchainStamp,
} from './manifest.ts';
import { assertFontsAvailable, stampFonts } from './fonts.ts';
import { Prng } from './prng.ts';
import { generateDocument } from './record.ts';
import { DEVICE_SCALE_FACTOR, launchBrowser, renderDocument } from './render.ts';
import { TEMPLATE_FONTS } from './templates.ts';

export const MANIFEST_PATH = path.join(CORPUS_DIR, 'manifest.json');
export const RECORDS_DIR = path.join(CORPUS_DIR, 'documents');
export const IMAGES_DIR = path.join(CORPUS_DIR, 'images');
/** Derived artifacts. Not committed: reproducible from the committed renders. */
export const DERIVED_DIR = path.join(CORPUS_DIR, '.derived');

/**
 * Which documents the swept-axis curves use.
 *
 * A fixed, seeded subset rather than the whole corpus, because each axis
 * multiplies the number of renderings and therefore the number of model calls.
 * Holding the subset fixed across both axes means the JPEG-quality curve and
 * the rotation curve are directly comparable to each other.
 */
export function sweepSubsetIndices(): number[] {
  // A fixed derived seed, so the subset is a property of the corpus rather
  // than of the order the sweeps happen to run in.
  const rng = new Prng((CORPUS_SEED ^ 0x5e_ec_71_09) >>> 0);
  const all = Array.from({ length: CORPUS_SIZE }, (_, i) => i);
  return rng
    .shuffled(all)
    .slice(0, SWEEP_SUBSET_SIZE)
    .sort((a, b) => a - b);
}

async function toolchainStamp(chromiumVersion: string): Promise<ToolchainStamp> {
  const vips = sharp.versions as Record<string, string>;
  return {
    node: process.versions.node,
    icu: process.versions.icu ?? 'unknown',
    chromium: chromiumVersion,
    sharp: vips['sharp'] ?? 'unknown',
    libvips: vips['vips'] ?? 'unknown',
    fonts: TEMPLATE_FONTS,
    fontFiles: await stampFonts([...new Set(Object.values(TEMPLATE_FONTS))]),
    deviceScaleFactor: DEVICE_SCALE_FACTOR,
  };
}

/**
 * Compare the current environment against the one that produced the committed
 * pixels.
 *
 * The committed renders only reproduce under the recorded toolchain. This does
 * not fail verification — the committed files are intact either way, and
 * hashing them is a separate check — but it is what tells a reader that
 * regenerating here would produce different bytes, and why.
 */
export interface ToolchainDifference {
  field: string;
  committed: string;
  current: string;
}

export async function toolchainDifferences(
  manifest: CorpusManifest,
  chromiumVersion: string,
): Promise<ToolchainDifference[]> {
  const current = await toolchainStamp(chromiumVersion);
  const recorded = manifest.toolchain;
  const differences: ToolchainDifference[] = [];

  for (const field of ['node', 'icu', 'chromium', 'sharp', 'libvips'] as const) {
    if (current[field] !== recorded[field]) {
      differences.push({ field, committed: recorded[field], current: current[field] });
    }
  }
  const recordedFonts = new Map(recorded.fontFiles.map((f) => [f.family, f.sha256]));
  for (const stamp of current.fontFiles) {
    const was = recordedFonts.get(stamp.family);
    if (was !== undefined && was !== stamp.sha256) {
      differences.push({
        field: `font:${stamp.family}`,
        committed: was ?? 'unknown',
        current: stamp.sha256 ?? 'unknown',
      });
    }
  }
  return differences;
}

export interface GenerateOptions {
  /** Generate fewer documents, for a smoke run. Never used for a published corpus. */
  limit?: number;
  /** Skip the swept-axis renders, which are the slow part of a smoke run. */
  skipSweeps?: boolean;
  onProgress?: (done: number, total: number, id: string) => void;
}

export async function generateCorpus(options: GenerateOptions = {}): Promise<CorpusManifest> {
  const total = options.limit ?? CORPUS_SIZE;

  // Fail before the first page is drawn rather than after the two hundredth.
  // The glyph-coverage assertion would catch a substituted face at render
  // time, but naming the missing family up front is the difference between a
  // one-line error and a confusing failure deep into a run.
  assertFontsAvailable(await stampFonts([...new Set(Object.values(TEMPLATE_FONTS))]));

  await rm(RECORDS_DIR, { recursive: true, force: true });
  await rm(IMAGES_DIR, { recursive: true, force: true });
  await rm(DERIVED_DIR, { recursive: true, force: true });
  await mkdir(RECORDS_DIR, { recursive: true });
  await mkdir(IMAGES_DIR, { recursive: true });
  await mkdir(DERIVED_DIR, { recursive: true });

  const browser = await launchBrowser();
  const documents: DocumentEntry[] = [];
  const sweepIndices = new Set(options.skipSweeps === true ? [] : sweepSubsetIndices());
  const jpegQuality: SweepEntry[] = [];
  const rotationDegrees: SweepEntry[] = [];
  const subsetDocumentIds: string[] = [];

  try {
    for (let index = 0; index < total; index += 1) {
      const { spec, truth, printed } = generateDocument(CORPUS_SEED, index);
      const rendered = await renderDocument(browser, spec, printed);

      const record: DocumentRecord = {
        spec,
        truth,
        boxes: rendered.boxes,
        feeBoxes: rendered.feeBoxes,
        cssWidth: rendered.cssWidth,
        cssHeight: rendered.cssHeight,
      };
      const recordJson = `${canonicalJson(record)}\n`;
      await writeFile(path.join(RECORDS_DIR, `${spec.id}.json`), recordJson, 'utf8');
      await writeFile(path.join(IMAGES_DIR, `${spec.id}.png`), rendered.png);

      const degraded = await degrade(rendered.png, spec.difficulty, spec.seed);
      await writeFile(
        path.join(DERIVED_DIR, `${spec.id}.${degraded.format === 'jpeg' ? 'jpg' : 'png'}`),
        degraded.image,
      );

      documents.push({
        id: spec.id,
        index,
        seed: spec.seed,
        language: spec.language,
        templateId: spec.templateId,
        difficulty: spec.difficulty,
        currency: spec.currency,
        digitScript: spec.digitScript,
        dateStyle: spec.dateStyle,
        narrationMode: spec.narrationMode,
        recordSha256: sha256Hex(recordJson),
        cleanPngSha256: sha256Hex(rendered.png),
        cleanPngBytes: rendered.png.length,
        degradedSha256: sha256Hex(degraded.image),
        degradedFormat: degraded.format,
        degradedBytes: degraded.image.length,
        widthPx: rendered.widthPx,
        heightPx: rendered.heightPx,
      });

      if (sweepIndices.has(index)) {
        subsetDocumentIds.push(spec.id);
        for (const quality of JPEG_QUALITY_SWEEP) {
          const out = await degradeJpegQuality(rendered.png, quality);
          await writeFile(path.join(DERIVED_DIR, `${spec.id}.q${quality}.jpg`), out.image);
          jpegQuality.push({
            documentId: spec.id,
            value: quality,
            sha256: sha256Hex(out.image),
            bytes: out.image.length,
          });
        }
        for (const degrees of ROTATION_SWEEP_DEGREES) {
          const out = await degradeRotation(rendered.png, degrees);
          await writeFile(path.join(DERIVED_DIR, `${spec.id}.r${degrees}.jpg`), out.image);
          rotationDegrees.push({
            documentId: spec.id,
            value: degrees,
            sha256: sha256Hex(out.image),
            bytes: out.image.length,
          });
        }
      }

      options.onProgress?.(index + 1, total, spec.id);
    }

    const manifest: CorpusManifest = {
      manifestVersion: MANIFEST_VERSION,
      generatorVersion: GENERATOR_VERSION,
      corpusSeed: CORPUS_SEED,
      size: documents.length,
      specHash: computeSpecHash(),
      toolchain: await toolchainStamp(browser.version()),
      documents,
      sweeps: { subsetDocumentIds, jpegQuality, rotationDegrees },
      corpusHash: computeCorpusHash(documents),
    };
    await writeFile(MANIFEST_PATH, `${canonicalJson(manifest)}\n`, 'utf8');
    return manifest;
  } finally {
    await browser.close();
  }
}

// ---------------------------------------------------------------------------
// Loading and verification
// ---------------------------------------------------------------------------

export async function loadManifest(): Promise<CorpusManifest> {
  return JSON.parse(await readFile(MANIFEST_PATH, 'utf8')) as CorpusManifest;
}

export async function loadRecord(id: string): Promise<DocumentRecord> {
  return JSON.parse(await readFile(path.join(RECORDS_DIR, `${id}.json`), 'utf8')) as DocumentRecord;
}

export async function corpusExists(): Promise<boolean> {
  try {
    await readFile(MANIFEST_PATH, 'utf8');
    return true;
  } catch {
    return false;
  }
}

export interface VerifyIssue {
  documentId: string;
  kind:
    | 'record-missing'
    | 'record-hash'
    | 'image-missing'
    | 'image-hash'
    | 'derived-hash'
    | 'extra-file'
    | 'spec-hash'
    | 'corpus-hash';
  detail: string;
}

/**
 * Verify the committed corpus against its manifest.
 *
 * Three separate claims are checked, and they fail for different reasons:
 *
 * - **The records and the committed PNGs match their hashes.** A failure here
 *   means the committed artifact was edited, which invalidates every number
 *   measured against it.
 * - **The derived images reproduce.** A failure here means the image library
 *   changed its output — a `sharp` or `libvips` upgrade — which would quietly
 *   move the degraded images the model actually sees.
 * - **The specification hash matches.** A failure here means a frozen
 *   distribution was changed, which is the one thing that must never happen
 *   quietly, because it is indistinguishable from tuning difficulty against a
 *   result.
 */
export interface VerifyOptions {
  /**
   * Re-derive only this many degraded images rather than all of them.
   *
   * Re-encoding two hundred page images takes long enough that running it in
   * the unit suite on every save would make the suite something people skip.
   * The unit test samples; `pnpm corpus:verify` in CI checks every one. The
   * sample is the first N documents in manifest order, not a random draw, so a
   * failure is reproducible.
   */
  sampleDerived?: number;
}

export async function verifyCorpus(options: VerifyOptions = {}): Promise<VerifyIssue[]> {
  const manifest = await loadManifest();
  const issues: VerifyIssue[] = [];
  const derivedBudget = options.sampleDerived ?? Number.POSITIVE_INFINITY;
  let derivedChecked = 0;

  const specHash = computeSpecHash();
  if (specHash !== manifest.specHash) {
    issues.push({
      documentId: '(corpus)',
      kind: 'spec-hash',
      detail: `frozen specification changed: manifest ${manifest.specHash.slice(0, 16)}, code ${specHash.slice(0, 16)}`,
    });
  }

  const corpusHash = computeCorpusHash(manifest.documents);
  if (corpusHash !== manifest.corpusHash) {
    issues.push({
      documentId: '(corpus)',
      kind: 'corpus-hash',
      detail: 'the manifest corpusHash does not match its own document entries',
    });
  }

  await mkdir(DERIVED_DIR, { recursive: true });

  for (const entry of manifest.documents) {
    const recordPath = path.join(RECORDS_DIR, `${entry.id}.json`);
    const imagePath = path.join(IMAGES_DIR, `${entry.id}.png`);

    let recordJson: string;
    try {
      recordJson = await readFile(recordPath, 'utf8');
    } catch {
      issues.push({ documentId: entry.id, kind: 'record-missing', detail: recordPath });
      continue;
    }
    if (sha256Hex(recordJson) !== entry.recordSha256) {
      issues.push({ documentId: entry.id, kind: 'record-hash', detail: recordPath });
    }

    let png: Buffer;
    try {
      png = await readFile(imagePath);
    } catch {
      issues.push({ documentId: entry.id, kind: 'image-missing', detail: imagePath });
      continue;
    }
    if (sha256Hex(png) !== entry.cleanPngSha256) {
      issues.push({
        documentId: entry.id,
        kind: 'image-hash',
        detail: 'committed render does not match the manifest',
      });
      continue;
    }

    if (derivedChecked < derivedBudget) {
      derivedChecked += 1;
      const degraded = await degrade(png, entry.difficulty, entry.seed);
      if (sha256Hex(degraded.image) !== entry.degradedSha256) {
        issues.push({
          documentId: entry.id,
          kind: 'derived-hash',
          detail: `degraded image did not reproduce (sharp ${sharp.versions.sharp}, libvips ${sharp.versions.vips})`,
        });
      }
    }
  }

  const recordFiles = await readdir(RECORDS_DIR);
  const known = new Set(manifest.documents.map((d) => `${d.id}.json`));
  for (const file of recordFiles) {
    if (!known.has(file)) {
      issues.push({ documentId: file, kind: 'extra-file', detail: 'not listed in the manifest' });
    }
  }

  return issues;
}

/**
 * Rebuild the derived images from the committed renders.
 *
 * Fast enough to run before every eval, which is deliberate: the derived
 * directory is not committed, so a checkout has the renders but not the
 * degraded variants, and silently falling back to the clean render would
 * publish an accuracy figure for a corpus that was never degraded.
 */
export async function materialiseDerived(): Promise<number> {
  const manifest = await loadManifest();
  await mkdir(DERIVED_DIR, { recursive: true });
  let written = 0;
  for (const entry of manifest.documents) {
    const png = await readFile(path.join(IMAGES_DIR, `${entry.id}.png`));
    const degraded = await degrade(png, entry.difficulty, entry.seed);
    const ext = degraded.format === 'jpeg' ? 'jpg' : 'png';
    await writeFile(path.join(DERIVED_DIR, `${entry.id}.${ext}`), degraded.image);
    written += 1;
  }
  return written;
}

/** Hash the manifest itself, for the run provenance header. */
export function manifestIdentity(manifest: CorpusManifest): string {
  return hashValue({
    corpusHash: manifest.corpusHash,
    specHash: manifest.specHash,
    generatorVersion: manifest.generatorVersion,
  });
}
