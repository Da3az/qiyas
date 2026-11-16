/**
 * A deterministic pseudo-random generator, implemented here rather than taken
 * from a package.
 *
 * The corpus is a committed artifact whose JSON must be reproducible from a
 * seed, forever, on any machine. A dependency's stream could change between
 * minor versions — that is not a hypothetical, it is the normal consequence of
 * a library improving its distribution quality — and every ground-truth record
 * would move with it. Thirty lines of well-specified algorithm is cheaper than
 * that risk.
 *
 * The algorithm is **xoshiro128\*\*** seeded through **SplitMix32**, both
 * published and fully specified by their constants. A test pins the first
 * values from a known seed, so a change to this file cannot silently reshuffle
 * the corpus.
 */

export class Prng {
  #s0: number;
  #s1: number;
  #s2: number;
  #s3: number;

  constructor(seed: number) {
    // SplitMix32 expands a single 32-bit seed into four well-mixed words.
    // Seeding xoshiro directly from a small integer leaves the first outputs
    // visibly correlated with the seed, which would make adjacent document
    // seeds produce suspiciously similar documents.
    let z = seed >>> 0;
    const next = (): number => {
      z = (z + 0x9e37_79b9) >>> 0;
      let x = z;
      x = Math.imul(x ^ (x >>> 16), 0x21f0_aaad) >>> 0;
      x = Math.imul(x ^ (x >>> 15), 0x735a_2d97) >>> 0;
      return (x ^ (x >>> 15)) >>> 0;
    };
    this.#s0 = next();
    this.#s1 = next();
    this.#s2 = next();
    this.#s3 = next();
  }

  /** Raw 32-bit output. */
  nextUint32(): number {
    const result = (Math.imul(rotl(Math.imul(this.#s1, 5) >>> 0, 7), 9) >>> 0) >>> 0;
    const t = (this.#s1 << 9) >>> 0;
    this.#s2 = (this.#s2 ^ this.#s0) >>> 0;
    this.#s3 = (this.#s3 ^ this.#s1) >>> 0;
    this.#s1 = (this.#s1 ^ this.#s2) >>> 0;
    this.#s0 = (this.#s0 ^ this.#s3) >>> 0;
    this.#s2 = (this.#s2 ^ t) >>> 0;
    this.#s3 = rotl(this.#s3, 11);
    return result;
  }

  /** Uniform in [0, 1). */
  next(): number {
    // 2**-32, so the result is a multiple of the generator's resolution and
    // never reaches 1.
    return this.nextUint32() * 2.3283064365386963e-10;
  }

  /**
   * Uniform integer in [min, max], inclusive.
   *
   * Uses rejection sampling rather than a modulo, because modulo biases the
   * low end of the range whenever the range does not divide 2**32. The bias is
   * tiny for small ranges, but an account-number generator calls this millions
   * of times and a biased digit distribution is exactly the kind of artifact
   * that would show up as a template-specific accuracy difference.
   */
  intBetween(min: number, max: number): number {
    if (!Number.isInteger(min) || !Number.isInteger(max)) {
      throw new TypeError('intBetween takes integers');
    }
    if (max < min) throw new RangeError(`empty range [${min}, ${max}]`);
    const span = max - min + 1;
    if (span <= 0 || span > 0x1_0000_0000) throw new RangeError('range too wide');
    const limit = Math.floor(0x1_0000_0000 / span) * span;
    let value = this.nextUint32();
    while (value >= limit) value = this.nextUint32();
    return min + (value % span);
  }

  /** True with probability `p`. */
  bool(p: number): boolean {
    if (p < 0 || p > 1) throw new RangeError(`probability out of range: ${p}`);
    return this.next() < p;
  }

  /** Uniform choice from a non-empty list. */
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new RangeError('pick from an empty list');
    const chosen = items[this.intBetween(0, items.length - 1)];
    if (chosen === undefined) throw new Error('unreachable: index in range');
    return chosen;
  }

  /**
   * Choice from a declared weight table.
   *
   * Every mix in the corpus specification — language, narration mode,
   * degradation level, template — goes through this, so the realised
   * distribution is a function of the declared weights and the seed and
   * nothing else.
   */
  pickWeighted<T extends string>(weights: Readonly<Record<T, number>>): T {
    const entries = Object.entries(weights) as Array<[T, number]>;
    let total = 0;
    for (const [, w] of entries) {
      if (w < 0) throw new RangeError('negative weight');
      total += w;
    }
    if (total <= 0) throw new RangeError('weights sum to zero');
    const target = this.next() * total;
    let cumulative = 0;
    for (const [key, w] of entries) {
      cumulative += w;
      if (target < cumulative) return key;
    }
    // Only reachable through floating-point accumulation at the very top of
    // the range; the last key is the correct answer there.
    const last = entries[entries.length - 1];
    if (last === undefined) throw new Error('unreachable: entries is non-empty');
    return last[0];
  }

  /** Fisher-Yates, returning a new array. */
  shuffled<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = this.intBetween(0, i);
      const a = out[i];
      const b = out[j];
      if (a === undefined || b === undefined) continue;
      out[i] = b;
      out[j] = a;
    }
    return out;
  }

  /** A string of `length` Western digits. */
  digits(length: number): string {
    let out = '';
    for (let i = 0; i < length; i += 1) out += String(this.intBetween(0, 9));
    return out;
  }

  /** A string of `length` characters drawn from an alphabet. */
  fromAlphabet(length: number, alphabet: string): string {
    const chars = [...alphabet];
    let out = '';
    for (let i = 0; i < length; i += 1) out += this.pick(chars);
    return out;
  }
}

function rotl(x: number, k: number): number {
  return (((x << k) | (x >>> (32 - k))) >>> 0) >>> 0;
}

/**
 * Derive a per-document seed from the corpus seed and the document index.
 *
 * Mixed rather than added, so document 1 and document 2 do not share most of
 * their generator state. With a bare `seed + index`, SplitMix32's first output
 * differs by a constant and adjacent documents come out visibly similar —
 * which would quietly correlate difficulty with document order.
 */
export function deriveSeed(corpusSeed: number, index: number): number {
  let x = (corpusSeed ^ Math.imul(index + 1, 0x9e37_79b9)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x21f0_aaad) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x735a_2d97) >>> 0;
  return (x ^ (x >>> 15)) >>> 0;
}
