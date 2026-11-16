import type { CostBreakdown } from '@qiyas/schema';

/**
 * A hard spend ceiling inside the harness.
 *
 * The point is that a loop bug cannot drain the account. Two details make the
 * difference between a guard that works and one that reads reassuringly:
 *
 * 1. **It accumulates from the same recorded tokens the cost column uses**, not
 *    from a separate estimate. A guard that reads a different source than the
 *    one production writes is how a real incident ran all day showing $9.00
 *    while billing $2,300.
 * 2. **It is checked after every call, and it aborts rather than warning.** A
 *    ceiling that logs and continues is not a ceiling.
 *
 * It is deliberately independent of the provider's own rolling ten-minute spend
 * cap, which cannot be relied on as an engineering guarantee: it surfaces as a
 * `429 RESOURCE_EXHAUSTED` indistinguishable from ordinary throttling, and its
 * remediation is support-mediated.
 */

export class SpendCeilingExceededError extends Error {
  readonly spentUsd: number;
  readonly ceilingUsd: number;
  readonly calls: number;

  constructor(spentUsd: number, ceilingUsd: number, calls: number) {
    super(
      `spend ceiling exceeded: $${spentUsd.toFixed(4)} over ${calls} calls, ceiling $${ceilingUsd.toFixed(2)}. ` +
        'The run is aborted and its partial records are kept. Raise QIYAS_SPEND_CEILING_USD only after confirming the spend is expected.',
    );
    this.name = 'SpendCeilingExceededError';
    this.spentUsd = spentUsd;
    this.ceilingUsd = ceilingUsd;
    this.calls = calls;
  }
}

export interface SpendSnapshot {
  spentUsd: number;
  ceilingUsd: number;
  calls: number;
  remainingUsd: number;
  /** Fraction of the ceiling consumed, for a progress line. */
  fractionUsed: number;
}

export class SpendGuard {
  readonly ceilingUsd: number;
  #spentUsd = 0;
  #calls = 0;

  constructor(ceilingUsd: number) {
    if (!(ceilingUsd > 0)) throw new RangeError('spend ceiling must be positive');
    this.ceilingUsd = ceilingUsd;
  }

  /**
   * Record a call's cost and abort if the ceiling is crossed.
   *
   * Called after the response, because the cost is only knowable from the
   * returned token counts. That means the ceiling can be exceeded by at most
   * one call's cost, which for this workload is a fraction of a cent — and the
   * alternative, estimating in advance, is precisely the "guard reads a
   * different number" failure above.
   */
  add(cost: CostBreakdown): SpendSnapshot {
    this.#spentUsd += cost.totalUsd;
    this.#calls += 1;
    if (this.#spentUsd > this.ceilingUsd) {
      throw new SpendCeilingExceededError(this.#spentUsd, this.ceilingUsd, this.#calls);
    }
    return this.snapshot();
  }

  /**
   * Whether there is room for another call, given the largest cost seen so
   * far. Used to stop a sweep cleanly at the boundary instead of throwing
   * mid-batch, so the partial run still writes a complete record.
   */
  hasHeadroomFor(estimatedUsd: number): boolean {
    return this.#spentUsd + estimatedUsd <= this.ceilingUsd;
  }

  snapshot(): SpendSnapshot {
    return {
      spentUsd: this.#spentUsd,
      ceilingUsd: this.ceilingUsd,
      calls: this.#calls,
      remainingUsd: Math.max(0, this.ceilingUsd - this.#spentUsd),
      fractionUsed: this.#spentUsd / this.ceilingUsd,
    };
  }
}
