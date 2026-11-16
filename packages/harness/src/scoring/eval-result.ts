import type { FieldKey } from '@qiyas/schema';
import type { RunProvenance } from '../run-record.ts';
import type { AggregateMetrics } from './score.ts';
import type { SliceDimension, SliceResult } from './slices.ts';
import type { Interval } from './stats.ts';
import type { OrientationVerdict } from './localisation.ts';

/**
 * The shape of a published row.
 *
 * Everything the README table prints comes from one of these, and every one of
 * them carries the provenance header. A number that cannot be traced back to a
 * file of this shape does not go in the table.
 */
export interface EvalResult {
  provenance: RunProvenance;

  metrics: AggregateMetrics;
  /** The honest interval: cluster bootstrap over documents. */
  interval: Interval;
  /**
   * The interval from pretending every field comparison is independent.
   *
   * Published beside the honest one, not instead of it. The gap between them
   * is the single clearest illustration of why the independent unit matters,
   * and stating it pre-empts the obvious objection that the wide interval is
   * just pessimism.
   */
  naiveInterval: Interval;

  perField: Record<FieldKey, { accuracy: number; n: number }>;
  slices: Record<SliceDimension, SliceResult[]>;

  /** Whether the undocumented bbox axis order appears to be wrong. */
  orientation: OrientationVerdict;

  cost: {
    totalUsd: number;
    perDocumentUsd: number;
    /** Tokens summed across the run, so the cost is reconstructable. */
    inputTokens: number;
    cachedTokens: number;
    outputTokens: number;
    thinkingTokens: number;
  };

  latency: {
    /**
     * Per-request model latency, excluding our own rate-limit backoff.
     *
     * Published separately from throughput because the two answer different
     * questions and are routinely conflated. A serial run measures the model;
     * a concurrent run measures the model plus our queueing.
     */
    modelMs: { p50: number; p95: number; p99: number; n: number };
    /**
     * Harness wall-clock throughput, documents per minute, at `concurrency`.
     *
     * Null for a row that makes no requests. "Infinite throughput" is not a
     * measurement, and writing one would put a number in the table that a
     * reader could compare against a real one.
     */
    documentsPerMinute: number | null;
    /** Requests retried after a rate-limit response, excluded from modelMs. */
    rateLimitedRequests: number;
    /** Requests that hit the timeout policy. Their own outcome class. */
    timedOutRequests: number;
    timeoutMs: number;
  };

  outcomes: {
    /** Counts by call outcome, so truncation is never read as a parse failure. */
    byOutcome: Record<string, number>;
    /** Calls where the constrained-decoding canary did not come back. */
    canaryFailures: number;
  };

  /** Set when the harness stopped the run at its spend ceiling. */
  abortedBySpendGuard?: boolean;
}

/** The subset the README table prints, in column order. */
export interface TableRow {
  version: string;
  fieldAccuracy: number;
  fieldAccuracyHalfWidth: number;
  hallucinationRate: number;
  omissionRate: number;
  localisationAccuracy: number;
  latencyP95Ms: number;
  costPerDocumentUsd: number;
}

export function toTableRow(result: EvalResult): TableRow {
  return {
    version: result.provenance.version,
    fieldAccuracy: result.metrics.fieldAccuracy,
    fieldAccuracyHalfWidth: result.interval.halfWidthPoints,
    hallucinationRate: result.metrics.hallucinationRate,
    omissionRate: result.metrics.omissionRate,
    localisationAccuracy: result.metrics.localisationAccuracy,
    latencyP95Ms: result.latency.modelMs.p95,
    costPerDocumentUsd: result.cost.perDocumentUsd,
  };
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
}

export function latencySummary(values: readonly number[]): {
  p50: number;
  p95: number;
  p99: number;
  n: number;
} {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    n: sorted.length,
  };
}
