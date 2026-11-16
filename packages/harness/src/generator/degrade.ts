import sharp from 'sharp';
import { DEGRADATION_RECIPES, type DegradationRecipe, type DifficultyTag } from './corpus-spec.ts';
import { Prng } from './prng.ts';

/**
 * Degradation, categorised honestly.
 *
 * What the image library can actually do was checked against its installed
 * type definitions rather than assumed:
 *
 * - **Primitives:** `grayscale`, `blur(sigma)`, `linear(a, b)`, `rotate(angle)`
 *   and JPEG quality. These are genuine libvips operations.
 * - **Not a primitive: gaussian noise.** There is no noise operation. What
 *   happens below is a *composited noise layer* under a blend mode, which is
 *   an approximation of additive sensor noise, not the real thing. It is named
 *   as an approximation in `docs/corpus.md` rather than described as noise.
 * - **Not achievable at all: perspective, keystone and page curl.** `affine`
 *   takes a 2x2 matrix, so it can rotate, scale and shear — all *linear*
 *   transforms. Perspective needs a 3x3 projective transform, which libvips
 *   does not expose here, and page curl needs a non-planar warp, which nothing
 *   in this toolchain does.
 *
 * That last limitation is the reason Phase 2 exists. Perspective, keystone and
 * curl are the characteristic artifacts of *photographing* a document, so the
 * holdout set is photographs — the one way to get that artifact class without
 * pretending to simulate it. A limitations list is a credibility asset; a
 * pipeline that claims to simulate a photograph is not.
 */

/**
 * Deterministic noise layer.
 *
 * Generated from the document's own seed, so the same document degrades the
 * same way every time. The alpha channel is a constant, and the RGB is a
 * single grey value per pixel — monochrome noise rather than per-channel,
 * which is closer to luminance noise from a sensor than independent RGB
 * would be.
 */
function noiseLayer(width: number, height: number, opacity: number, seed: number): Buffer {
  const rng = new Prng(seed);
  const alpha = Math.round(Math.max(0, Math.min(1, opacity)) * 255);
  const buf = Buffer.allocUnsafe(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const grey = rng.nextUint32() & 0xff;
    const o = i * 4;
    buf[o] = grey;
    buf[o + 1] = grey;
    buf[o + 2] = grey;
    buf[o + 3] = alpha;
  }
  return buf;
}

export interface DegradeResult {
  image: Buffer;
  /** `png` when the recipe is lossless, `jpeg` otherwise. */
  format: 'png' | 'jpeg';
  widthPx: number;
  heightPx: number;
}

/**
 * Apply a named difficulty recipe.
 *
 * The order is fixed and matters: optical effects (greyscale, blur, noise,
 * contrast) model what happened to the page and the sensor, and the encoder
 * runs last because compression artifacts are introduced by the file format,
 * after everything physical. Encoding first and blurring afterwards would
 * smooth away the very artifacts the quality setting is there to introduce.
 */
export async function degrade(
  png: Buffer,
  tag: DifficultyTag,
  seed: number,
): Promise<DegradeResult> {
  const recipe: DegradationRecipe = DEGRADATION_RECIPES[tag];
  const meta = await sharp(png).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width === 0 || height === 0) throw new Error('could not read image dimensions');

  let pipeline = sharp(png);
  if (recipe.grayscale) pipeline = pipeline.grayscale();
  if (recipe.blurSigma !== null) pipeline = pipeline.blur(recipe.blurSigma);

  if (recipe.noiseOpacity !== null) {
    pipeline = pipeline.composite([
      {
        input: noiseLayer(width, height, recipe.noiseOpacity, seed),
        raw: { width, height, channels: 4 },
        blend: 'overlay',
      },
    ]);
  }

  if (recipe.linear !== null) {
    pipeline = pipeline.linear(recipe.linear.multiplier, recipe.linear.offset);
  }

  if (recipe.jpegQuality !== null) {
    const image = await pipeline
      .jpeg({ quality: recipe.jpegQuality, chromaSubsampling: '4:2:0', mozjpeg: false })
      .toBuffer();
    return { image, format: 'jpeg', widthPx: width, heightPx: height };
  }

  const image = await pipeline.png({ compressionLevel: 9, effort: 10 }).toBuffer();
  return { image, format: 'png', widthPx: width, heightPx: height };
}

/**
 * The JPEG-quality sweep: one axis, varied alone.
 *
 * Publishing an accuracy-versus-degradation curve is immune to the charge that
 * difficulty was tuned until the baseline failed, in a way that a single
 * operating point is not. It is also a stronger artifact than a point estimate.
 */
export async function degradeJpegQuality(png: Buffer, quality: number): Promise<DegradeResult> {
  const meta = await sharp(png).metadata();
  const image = await sharp(png)
    .jpeg({ quality, chromaSubsampling: '4:2:0', mozjpeg: false })
    .toBuffer();
  return { image, format: 'jpeg', widthPx: meta.width ?? 0, heightPx: meta.height ?? 0 };
}

/**
 * The rotation sweep: its own independent axis, deliberately not bundled into
 * a difficulty level.
 *
 * Image skew is a documented trigger for digit corruption in vision models —
 * wrong or extra digits appearing in reference and amount fields, vanishing
 * when the image is aligned. That is the exact failure mode in the exact
 * fields this project measures, so folding rotation into "moderate" would hide
 * the finding inside a composite. Keeping it separate also makes
 * deskew-before-sending a legitimate intervention row with zero model cost.
 *
 * **Localisation is not scored on this axis.** Rotation expands the canvas and
 * moves every box, so a box comparison here would measure our own coordinate
 * arithmetic rather than the model. The sweep reports value accuracy only, and
 * `docs/corpus.md` says so.
 */
export async function degradeRotation(png: Buffer, degrees: number): Promise<DegradeResult> {
  const rotated = sharp(png).rotate(degrees, { background: '#ffffff' });
  const { data, info } = await rotated
    .jpeg({ quality: 90, chromaSubsampling: '4:4:4' })
    .toBuffer({ resolveWithObject: true });
  return { image: data, format: 'jpeg', widthPx: info.width, heightPx: info.height };
}

/**
 * What this pipeline can and cannot do, as data rather than prose, so the
 * documentation generator and a test can both read it.
 */
export const DEGRADATION_CAPABILITIES = {
  primitive: [
    'grayscale',
    'gaussian blur',
    'linear contrast and brightness',
    'rotation',
    'JPEG quality',
  ],
  approximated: ['sensor noise (composited monochrome noise layer under an overlay blend)'],
  unavailable: [
    'perspective and keystone (affine is a 2x2 linear transform; projective needs 3x3)',
    'page curl and non-planar warp',
    'spatially varying lens blur',
    'directional shadows and specular highlights',
    'print halftoning, toner speckle, ink bleed, paper show-through',
  ],
} as const;
