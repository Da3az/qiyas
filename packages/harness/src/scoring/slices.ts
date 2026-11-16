import type { DocumentEntry } from '../generator/manifest.ts';
import { aggregate, type AggregateMetrics, type DocumentScore } from './score.ts';
import { clusterBootstrapCI, type Interval } from './stats.ts';

/**
 * Slicing.
 *
 * Every metric is sliced by language and difficulty, and by three further
 * dimensions the corpus varies deliberately. **Slices are reported, never
 * gated.** Gating four metrics across two languages and five tags would be
 * about thirty-five simultaneous tests, which at a 5% level means one or two
 * spurious trips per pull request forever with no bug present. The gate
 * corrects a handful of metrics; this file produces everything else, ungated,
 * for a reader to look at.
 *
 * Each slice carries its own n and its own interval. A slice of twelve
 * documents has an interval wide enough to swallow most differences, and
 * printing it without that interval would invite exactly the over-reading the
 * rest of the project is built to avoid.
 */

export const SLICE_DIMENSIONS = [
  'language',
  'difficulty',
  'digitScript',
  'dateStyle',
  'narrationMode',
  'currency',
  'templateId',
] as const;

export type SliceDimension = (typeof SLICE_DIMENSIONS)[number];

export interface SliceResult {
  dimension: SliceDimension;
  value: string;
  n: number;
  metrics: AggregateMetrics;
  interval: Interval;
  /**
   * True when n is small enough that the interval cannot resolve a difference
   * worth caring about. `docs/evals.md` states plainly where that is the case
   * rather than letting a reader infer precision from a decimal point.
   */
  underpowered: boolean;
}

/** Below this, a slice's interval is wider than most differences of interest. */
export const UNDERPOWERED_N = 25;

export function sliceBy(
  scores: readonly DocumentScore[],
  entries: readonly DocumentEntry[],
  dimension: SliceDimension,
): SliceResult[] {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const groups = new Map<string, DocumentScore[]>();

  for (const score of scores) {
    const entry = byId.get(score.documentId);
    if (entry === undefined) continue;
    const value = String(entry[dimension]);
    const group = groups.get(value) ?? [];
    group.push(score);
    groups.set(value, group);
  }

  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([value, group]) => ({
      dimension,
      value,
      n: group.length,
      metrics: aggregate(group),
      interval: clusterBootstrapCI(
        group.map((s) => ({ documentId: s.documentId, repeats: [s.weighted] })),
      ),
      underpowered: group.length < UNDERPOWERED_N,
    }));
}

export function allSlices(
  scores: readonly DocumentScore[],
  entries: readonly DocumentEntry[],
): Record<SliceDimension, SliceResult[]> {
  const out = {} as Record<SliceDimension, SliceResult[]>;
  for (const dimension of SLICE_DIMENSIONS) {
    out[dimension] = sliceBy(scores, entries, dimension);
  }
  return out;
}

/** How many slice figures a run publishes, for the multiplicity note. */
export function countSliceFigures(slices: Record<SliceDimension, SliceResult[]>): number {
  return Object.values(slices).reduce((sum, results) => sum + results.length, 0);
}
