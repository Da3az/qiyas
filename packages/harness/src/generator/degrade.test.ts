import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import {
  DEGRADATION_RECIPES,
  JPEG_QUALITY_SWEEP,
  NOT_SIMULATED,
  ROTATION_SWEEP_DEGREES,
} from './corpus-spec.ts';
import {
  DEGRADATION_CAPABILITIES,
  degrade,
  degradeJpegQuality,
  degradeRotation,
} from './degrade.ts';
import { sha256Hex } from '../hash.ts';

/** A small page-like image: white ground with dark text-sized marks. */
async function fixture(): Promise<Buffer> {
  const width = 320;
  const height = 240;
  const raw = Buffer.alloc(width * height * 3, 0xff);
  for (let y = 40; y < 60; y += 1) {
    for (let x = 30; x < 290; x += 3) {
      const o = (y * width + x) * 3;
      raw[o] = 0x14;
      raw[o + 1] = 0x16;
      raw[o + 2] = 0x1a;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
}

async function pixels(image: Buffer): Promise<Buffer> {
  return sharp(image).raw().toBuffer();
}

describe('what the pipeline claims it can do', () => {
  it('names perspective, keystone and page curl as unavailable, not as covered', () => {
    // `affine` takes a 2x2 matrix, so it can rotate, scale and shear — all
    // linear. Perspective needs a 3x3 projective transform. Claiming to
    // simulate a photographed page would be the opposite of a credibility
    // asset.
    const unavailable = DEGRADATION_CAPABILITIES.unavailable.join(' ').toLowerCase();
    expect(unavailable).toContain('perspective');
    expect(unavailable).toContain('keystone');
    expect(unavailable).toContain('curl');
  });

  it('calls its noise an approximation rather than noise', () => {
    const approximated = DEGRADATION_CAPABILITIES.approximated.join(' ').toLowerCase();
    expect(approximated).toContain('composited');
    expect(approximated).toContain('blend');
    expect(DEGRADATION_CAPABILITIES.primitive.join(' ').toLowerCase()).not.toContain('noise');
  });

  it('keeps the specification limitation list consistent with the capability list', () => {
    const spec = NOT_SIMULATED.join(' ').toLowerCase();
    expect(spec).toContain('perspective');
    expect(spec).toContain('curl');
  });
});

describe('recipes', () => {
  it('leaves a clean document pixel-identical', async () => {
    const png = await fixture();
    const result = await degrade(png, 'clean', 1);
    expect(result.format).toBe('png');
    expect(await pixels(result.image)).toEqual(await pixels(png));
  });

  it('encodes every other level as JPEG, because that is what a scan is', async () => {
    const png = await fixture();
    for (const tag of ['light', 'moderate', 'heavy'] as const) {
      expect((await degrade(png, tag, 1)).format).toBe('jpeg');
    }
  });

  it('is deterministic for a given document seed', async () => {
    const png = await fixture();
    const a = await degrade(png, 'heavy', 4242);
    const b = await degrade(png, 'heavy', 4242);
    expect(sha256Hex(a.image)).toBe(sha256Hex(b.image));
  });

  it('varies the noise layer with the document seed', async () => {
    // Otherwise every heavily degraded document would carry the identical
    // noise pattern, which a model could in principle learn around.
    const png = await fixture();
    const a = await degrade(png, 'heavy', 1);
    const b = await degrade(png, 'heavy', 2);
    expect(sha256Hex(a.image)).not.toBe(sha256Hex(b.image));
  });

  it('does not vary a noise-free level with the seed', async () => {
    const png = await fixture();
    const a = await degrade(png, 'light', 1);
    const b = await degrade(png, 'light', 999);
    expect(sha256Hex(a.image)).toBe(sha256Hex(b.image));
  });

  it('gets monotonically harsher from light to heavy', async () => {
    const png = await fixture();
    const sizes = await Promise.all(
      (['light', 'moderate', 'heavy'] as const).map(
        async (t) => (await degrade(png, t, 7)).image.length,
      ),
    );
    // Lower quality and heavier blur both shrink a JPEG of a mostly-white page.
    expect(sizes[0]).toBeGreaterThan(sizes[2] ?? 0);
  });

  it('preserves the image dimensions', async () => {
    const png = await fixture();
    for (const tag of Object.keys(DEGRADATION_RECIPES) as Array<keyof typeof DEGRADATION_RECIPES>) {
      const out = await degrade(png, tag, 11);
      expect(out.widthPx).toBe(320);
      expect(out.heightPx).toBe(240);
    }
  });
});

describe('the swept axes', () => {
  it('shrinks the file as JPEG quality falls', async () => {
    const png = await fixture();
    const sizes: number[] = [];
    for (const q of JPEG_QUALITY_SWEEP) {
      sizes.push((await degradeJpegQuality(png, q)).image.length);
    }
    for (let i = 1; i < sizes.length; i += 1) {
      expect(sizes[i] ?? 0).toBeLessThanOrEqual(sizes[i - 1] ?? 0);
    }
  });

  it('leaves the canvas alone at zero degrees and expands it otherwise', async () => {
    const png = await fixture();
    const flat = await degradeRotation(png, 0);
    expect(flat.widthPx).toBe(320);
    expect(flat.heightPx).toBe(240);
    for (const degrees of ROTATION_SWEEP_DEGREES.filter((d) => d !== 0)) {
      const out = await degradeRotation(png, degrees);
      expect(out.widthPx).toBeGreaterThan(320);
      expect(out.heightPx).toBeGreaterThan(240);
    }
  });

  it('sweeps rotation at the small angles a real page actually has', () => {
    // The reported failure mode — digits corrupted on a skewed scan — appears
    // at the skew a photographed or hastily fed page has, not at 45 degrees.
    expect(Math.max(...ROTATION_SWEEP_DEGREES)).toBeLessThanOrEqual(15);
    expect(ROTATION_SWEEP_DEGREES).toContain(0);
  });
});
