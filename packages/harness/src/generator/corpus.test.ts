import { describe, expect, it } from 'vitest';
import { BOX_COORD_MAX, canonicalJson } from '@qiyas/schema';
import { CORPUS_SEED, CORPUS_SIZE, SWEEP_SUBSET_SIZE } from './corpus-spec.ts';
import { loadManifest, loadRecord, sweepSubsetIndices, verifyCorpus } from './corpus.ts';
import { computeCorpusHash, computeSpecHash } from './manifest.ts';
import { generateDocument } from './record.ts';

/**
 * The committed corpus is an artifact, and these are the tests that keep it one.
 *
 * A seed fixes the JSON but not the pixels: the rendered page depends on the
 * Chromium build, the font binaries, HarfBuzz and fontconfig. So a CI job that
 * regenerated the corpus would show accuracy deltas on a no-op change and the
 * regression gate would flap for reasons unrelated to the model. The renders
 * are committed instead, and these assertions are what make "committed" mean
 * something.
 */

const manifest = await loadManifest();

describe('the manifest describes the committed corpus', () => {
  it('has the full corpus, not a smoke run', () => {
    expect(manifest.documents).toHaveLength(CORPUS_SIZE);
    expect(manifest.corpusSeed).toBe(CORPUS_SEED);
  });

  it('matches the frozen specification hash', () => {
    // A failure here means a weight, menu or degradation recipe in
    // corpus-spec.ts changed. That is the one thing that must never happen
    // quietly: after a baseline has run, it is indistinguishable from tuning
    // difficulty against a result.
    expect(manifest.specHash).toBe(computeSpecHash());
  });

  it('matches its own document entries', () => {
    expect(manifest.corpusHash).toBe(computeCorpusHash(manifest.documents));
  });

  it('stamps the toolchain that produced the pixels', () => {
    expect(manifest.toolchain.chromium).toMatch(/^\d+\./);
    expect(manifest.toolchain.sharp).toMatch(/^\d+\./);
    expect(manifest.toolchain.libvips).toMatch(/^\d+\./);
    expect(manifest.toolchain.icu).toMatch(/^\d+/);
    expect(Object.keys(manifest.toolchain.fonts)).toHaveLength(8);
  });

  it('excludes the toolchain stamp from the corpus hash', () => {
    // The stamp is recorded so a reader can see which Chromium and which
    // fonts produced the committed pixels. Hashing it would change the corpus
    // identity on a Node patch release that touched nothing visible.
    const withOtherToolchain = {
      ...manifest,
      toolchain: { ...manifest.toolchain, node: 'v0.0.0' },
    };
    expect(computeCorpusHash(withOtherToolchain.documents)).toBe(manifest.corpusHash);
  });
});

describe('the committed records still match the generator', () => {
  it('reproduces every ground-truth record from the seed', async () => {
    // The JSON half of the corpus *is* reproducible from the seed, unlike the
    // pixels. If this fails, the generator changed and the committed renders
    // no longer depict the committed ground truth.
    for (const entry of manifest.documents) {
      const record = await loadRecord(entry.id);
      const regenerated = generateDocument(CORPUS_SEED, entry.index);
      expect(canonicalJson(record.truth), entry.id).toBe(canonicalJson(regenerated.truth));
      expect(canonicalJson(record.spec), entry.id).toBe(canonicalJson(regenerated.spec));
    }
  }, 60_000);
});

describe('bounding-box ground truth', () => {
  it('has a box for every field each document prints, and none for absent fields', async () => {
    for (const entry of manifest.documents.slice(0, 60)) {
      const record = await loadRecord(entry.id);
      const boxed = new Set(Object.keys(record.boxes));
      // Always printed.
      for (const field of ['reference', 'valueDate', 'currency', 'amount', 'totalDebited']) {
        expect(boxed.has(field), `${entry.id} missing ${field}`).toBe(true);
      }
      // Present exactly when the document prints them.
      expect(boxed.has('narration')).toBe(record.truth.narration !== null);
      expect(boxed.has('senderAccount')).toBe(record.truth.senderAccount !== null);
      expect(boxed.has('totalFees')).toBe(record.truth.totalFeesMinor !== null);
    }
  }, 30_000);

  it('places every box inside the page with positive area', async () => {
    for (const entry of manifest.documents.slice(0, 60)) {
      const record = await loadRecord(entry.id);
      for (const [field, box] of Object.entries(record.boxes)) {
        const [ymin, xmin, ymax, xmax] = box;
        for (const v of box) {
          expect(Number.isInteger(v)).toBe(true);
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(BOX_COORD_MAX);
        }
        expect(ymax, `${entry.id} ${field}`).toBeGreaterThan(ymin);
        expect(xmax, `${entry.id} ${field}`).toBeGreaterThan(xmin);
      }
    }
  }, 30_000);

  it('gives every fee line its own box', async () => {
    for (const entry of manifest.documents.slice(0, 60)) {
      const record = await loadRecord(entry.id);
      expect(Object.keys(record.feeBoxes).sort()).toEqual(
        record.truth.fees.map((f) => f.label).sort(),
      );
    }
  }, 30_000);
});

describe('the swept axes', () => {
  it('uses a deterministic subset', () => {
    expect(sweepSubsetIndices()).toEqual(sweepSubsetIndices());
    expect(sweepSubsetIndices()).toHaveLength(SWEEP_SUBSET_SIZE);
  });

  it('holds the same documents across both axes, so the curves are comparable', () => {
    const jpegDocs = new Set(manifest.sweeps.jpegQuality.map((e) => e.documentId));
    const rotationDocs = new Set(manifest.sweeps.rotationDegrees.map((e) => e.documentId));
    expect([...jpegDocs].sort()).toEqual([...rotationDocs].sort());
    expect(jpegDocs.size).toBe(SWEEP_SUBSET_SIZE);
  });

  it('covers both languages in the sweep subset', () => {
    const byId = new Map(manifest.documents.map((d) => [d.id, d]));
    const languages = new Set(
      manifest.sweeps.subsetDocumentIds.map((id) => byId.get(id)?.language),
    );
    expect(languages).toEqual(new Set(['ar', 'en']));
  });
});

describe('the committed artifact reproduces', () => {
  it('matches every record and render hash, and a sample of the derived images', async () => {
    // Every record and every committed PNG is hashed here; the derived images
    // are sampled, because re-encoding two hundred page images on every save
    // would make the suite something people skip. `pnpm corpus:verify` in CI
    // re-derives all of them.
    const issues = await verifyCorpus({ sampleDerived: 12 });
    expect(issues).toEqual([]);
  }, 120_000);
});
