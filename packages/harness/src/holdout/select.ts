import { CORPUS_SEED } from '../generator/corpus-spec.ts';
import type { DocumentEntry } from '../generator/manifest.ts';
import { Prng } from '../generator/prng.ts';

/**
 * Which documents go into the holdout set.
 *
 * Deterministic, from a seed derived from the corpus seed, so the selection is
 * a property of the corpus rather than of whoever ran the command. The
 * selection is **stratified** by language and difficulty: a 25-document draw
 * is small enough that a uniform random sample could easily come back 19
 * English or with no heavy-degradation documents at all, and the holdout's
 * whole purpose is to probe the gap between synthetic and real on the same
 * distribution the synthetic set covers.
 */

export const HOLDOUT_SIZE = 25;

/** A seed of its own, so changing the sweep subset cannot move the holdout. */
const HOLDOUT_SEED = (CORPUS_SEED ^ 0x40_1d_00_71) >>> 0;

export function selectHoldout(
  documents: readonly DocumentEntry[],
  size = HOLDOUT_SIZE,
): DocumentEntry[] {
  const rng = new Prng(HOLDOUT_SEED);

  // Stratify by the two dimensions the holdout is meant to be representative
  // on. Within a stratum the draw is random; across strata the counts are
  // proportional, rounded so the total lands on `size`.
  const strata = new Map<string, DocumentEntry[]>();
  for (const doc of documents) {
    const key = `${doc.language}/${doc.difficulty}`;
    const group = strata.get(key) ?? [];
    group.push(doc);
    strata.set(key, group);
  }

  const keys = [...strata.keys()].sort();
  const chosen: DocumentEntry[] = [];
  const remainders: Array<{ key: string; remainder: number }> = [];

  for (const key of keys) {
    const group = strata.get(key) ?? [];
    const exact = (group.length / documents.length) * size;
    const take = Math.floor(exact);
    remainders.push({ key, remainder: exact - take });
    chosen.push(...rng.shuffled(group).slice(0, take));
  }

  // Largest-remainder, so the rounding does not systematically starve the
  // smallest stratum — which here is the one the holdout most needs: heavily
  // degraded Arabic.
  remainders.sort((a, b) => b.remainder - a.remainder || a.key.localeCompare(b.key));
  let index = 0;
  while (chosen.length < size && index < remainders.length * 4) {
    const entry = remainders[index % remainders.length];
    index += 1;
    if (entry === undefined) continue;
    const group = strata.get(entry.key) ?? [];
    const next = rng.shuffled(group).find((d) => !chosen.some((c) => c.id === d.id));
    if (next !== undefined) chosen.push(next);
  }

  return chosen.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * The expected interval width at this sample size, stated up front.
 *
 * At n ≈ 25, clustered by document, a proportion near the middle of the range
 * carries a 95% interval of roughly ±13 points once clustering is accounted
 * for. That is not a reason to skip the holdout — it is the reason the column
 * **must** be published with its interval. Printing a holdout figure to two
 * significant figures beside a much tighter synthetic number is a comparison a
 * skeptic takes apart in one line.
 */
export const EXPECTED_HALF_WIDTH_POINTS = 13;
