import type { TokenCounts } from '@qiyas/schema';

/**
 * The per-call shape the tracer annotates.
 *
 * Declared here rather than imported from the harness so the API package does
 * not depend on the harness — which exists to call models and must not be
 * reachable from the request path.
 */
export interface CallRecord {
  tokens: TokenCounts;
  finishReason: string | undefined;
  outcome: string;
  costUsd: number;
  modelLatencyMs: number;
  afterRateLimit: boolean;
  canary: string | null;
}
