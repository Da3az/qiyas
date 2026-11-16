import { FIELD_SPEC, type BoundingBox, type BoxableField } from '@qiyas/schema';

/**
 * Localisation, scored separately from value.
 *
 * A right value in the wrong place is a distinct failure from a wrong value,
 * and conflating them hides which one a system actually has. A model that
 * reads the amount correctly but points at the fee line has not grounded its
 * answer, and on a real document that is the difference between an extraction
 * a reviewer can check in two seconds and one they have to hunt for.
 */

export function iou(a: BoundingBox, b: BoundingBox): number {
  const [aYmin, aXmin, aYmax, aXmax] = a;
  const [bYmin, bXmin, bYmax, bXmax] = b;

  const interY = Math.max(0, Math.min(aYmax, bYmax) - Math.max(aYmin, bYmin));
  const interX = Math.max(0, Math.min(aXmax, bXmax) - Math.max(aXmin, bXmin));
  const intersection = interY * interX;
  if (intersection <= 0) return 0;

  const areaA = Math.max(0, aYmax - aYmin) * Math.max(0, aXmax - aXmin);
  const areaB = Math.max(0, bYmax - bYmin) * Math.max(0, bXmax - bXmin);
  const union = areaA + areaB - intersection;
  return union <= 0 ? 0 : intersection / union;
}

/** `[ymin, xmin, ymax, xmax]` read as `[xmin, ymin, xmax, ymax]`. */
export function transpose(box: BoundingBox): BoundingBox {
  return [box[1], box[0], box[3], box[2]];
}

export interface BoxOutcome {
  field: BoxableField;
  iou: number;
  /** The same comparison under the transposed axis convention. */
  transposedIou: number;
  threshold: number;
  hit: boolean;
  /** Ground truth has a box and the model returned none. */
  missing: boolean;
  /** Ground truth has no box — the field is not on the page — but one came back. */
  spurious: boolean;
}

export interface LocalisationResult {
  outcomes: BoxOutcome[];
  /** Hits over fields that have a ground-truth box. */
  accuracy: number;
  /** All IoU values for fields present in both, for the distribution plot. */
  ious: number[];
  /** Mean IoU under the declared convention, and under the transposed one. */
  meanIou: number;
  meanTransposedIou: number;
}

/**
 * Score localisation, and check the axis-order assumption while doing it.
 *
 * The provider documents that detection coordinates are normalised to 0-1000.
 * It does **not** document the axis order; `[ymin, xmin, ymax, xmax]` is only
 * what its cookbook examples use. So every comparison is also computed under
 * the transposed convention. If the transposed mean is systematically higher
 * across a run, the assumption is wrong and the run is flagged rather than
 * published — which is cheaper than discovering it as an unexplained
 * localisation floor.
 */
export function scoreLocalisation(
  expected: Partial<Record<BoxableField, BoundingBox>>,
  predicted: Partial<Record<string, BoundingBox | null>>,
): LocalisationResult {
  const outcomes: BoxOutcome[] = [];
  const ious: number[] = [];
  const transposedIous: number[] = [];

  const fields = new Set<string>([...Object.keys(expected), ...Object.keys(predicted)]);

  for (const field of fields) {
    const want = expected[field as BoxableField];
    const got = predicted[field] ?? null;
    const threshold = FIELD_SPEC[field as keyof typeof FIELD_SPEC]?.bboxIouThreshold ?? 0.5;

    if (want === undefined) {
      if (got !== null) {
        outcomes.push({
          field: field as BoxableField,
          iou: 0,
          transposedIou: 0,
          threshold,
          hit: false,
          missing: false,
          spurious: true,
        });
      }
      continue;
    }
    if (got === null) {
      outcomes.push({
        field: field as BoxableField,
        iou: 0,
        transposedIou: 0,
        threshold,
        hit: false,
        missing: true,
        spurious: false,
      });
      continue;
    }

    const score = iou(want, got);
    const transposedScore = iou(want, transpose(got));
    ious.push(score);
    transposedIous.push(transposedScore);
    outcomes.push({
      field: field as BoxableField,
      iou: score,
      transposedIou: transposedScore,
      threshold,
      hit: score >= threshold,
      missing: false,
      spurious: false,
    });
  }

  const denominator = Object.keys(expected).length;
  const hits = outcomes.filter((o) => o.hit).length;
  const mean = (xs: number[]) => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);

  return {
    outcomes,
    accuracy: denominator === 0 ? 1 : hits / denominator,
    ious,
    meanIou: mean(ious),
    meanTransposedIou: mean(transposedIous),
  };
}

export interface OrientationVerdict {
  meanIou: number;
  meanTransposedIou: number;
  /** True when the transposed reading is meaningfully better. */
  conventionLikelyWrong: boolean;
}

/**
 * Decide, over a whole run, whether the declared axis order is wrong.
 *
 * A margin is required rather than a bare comparison: on a nearly square box
 * the two readings are close, and noise alone would flip the sign on
 * individual documents. The question is whether the *run* as a whole reads
 * better transposed.
 */
export function judgeOrientation(
  results: readonly LocalisationResult[],
  margin = 0.05,
): OrientationVerdict {
  const declared: number[] = [];
  const transposed: number[] = [];
  for (const r of results) {
    // Read both from `outcomes`, where the two readings sit on the same row.
    // Zipping `ious` against `outcomes` by index would misalign, because
    // `outcomes` also carries the missing and spurious boxes that have no IoU.
    for (const outcome of r.outcomes) {
      if (outcome.missing || outcome.spurious) continue;
      declared.push(outcome.iou);
      transposed.push(outcome.transposedIou);
    }
  }
  const mean = (xs: number[]) => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
  const meanIou = mean(declared);
  const meanTransposedIou = mean(transposed);
  return {
    meanIou,
    meanTransposedIou,
    conventionLikelyWrong: meanTransposedIou > meanIou + margin,
  };
}
