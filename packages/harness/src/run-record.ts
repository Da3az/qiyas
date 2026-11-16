import type { ModelId, TokenCounts } from '@qiyas/schema';

/**
 * What a run persists.
 *
 * Persisted, not logged. A figure in the README has to be reconstructable from
 * stored rows; a log line that has rotated away is not evidence. Every number
 * published in `docs/evidence/` carries the provenance header below, and a
 * number without one is not publishable because it cannot be reconstructed.
 */

// ---------------------------------------------------------------------------
// Finish-reason classification
// ---------------------------------------------------------------------------

/**
 * Finish reasons are classified, never lumped.
 *
 * The distinction that matters most is `truncated` versus `parse_failure`.
 * `maxOutputTokens` is a ceiling shared between thinking and output, so
 * hitting it mid-reasoning returns **empty output** with
 * `finishReason: MAX_TOKENS` — which looks exactly like unparseable JSON.
 * Misattributing it would corrupt parse-failure rate, the one metric v1 is
 * meant to drive to zero by construction.
 */
export type CallOutcome =
  | 'ok'
  | 'empty'
  | 'truncated'
  | 'continuation'
  | 'refused'
  | 'language_refusal'
  | 'malformed'
  | 'parse_failure'
  | 'schema_rejected'
  | 'timeout'
  | 'rate_limited'
  | 'spend_capped'
  | 'transport_error'
  | 'other';

/**
 * Outcomes that mean "the model produced something we can try to parse".
 * Everything else is an operational outcome and is reported separately from
 * accuracy, never folded into it.
 */
export const PARSEABLE_OUTCOMES: readonly CallOutcome[] = ['ok', 'continuation'];

const REFUSAL_REASONS = new Set([
  'SAFETY',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'SPII',
  'RECITATION',
  'PUP_LIMITED_DISABLED',
  'MODEL_ARMOR',
  'IMAGE_SAFETY',
  'IMAGE_PROHIBITED_CONTENT',
  'IMAGE_RECITATION',
  'IMAGE_OTHER',
  'NO_IMAGE',
]);

/**
 * Map a provider finish reason plus whether the candidate had content onto an
 * outcome.
 *
 * `hasContent` is a separate argument because success and empty are not
 * mutually exclusive: `finishReason: STOP` with an empty parts array and zero
 * output tokens has been reproduced. `STOP` is necessary but not sufficient.
 *
 * There is no closed `switch` here on purpose — the SDK gained finish-reason
 * members as recently as 3.3.0, so an unrecognised value must fall through to
 * `other` rather than crashing or being silently treated as success.
 */
export function classifyFinish(finishReason: string | undefined, hasContent: boolean): CallOutcome {
  if (finishReason === undefined || finishReason === '') {
    // An absent finish reason is not STOP. On a stream it means the stream
    // ended without a terminal event, which is a retryable failure.
    return 'other';
  }
  if (finishReason === 'MAX_TOKENS') return 'truncated';
  if (finishReason === 'CONTINUATION') return 'continuation';
  if (finishReason === 'LANGUAGE') return 'language_refusal';
  if (finishReason === 'MALFORMED_RESPONSE' || finishReason === 'MALFORMED_FUNCTION_CALL') {
    return 'malformed';
  }
  if (REFUSAL_REASONS.has(finishReason)) return 'refused';
  if (finishReason === 'STOP') return hasContent ? 'ok' : 'empty';
  return 'other';
}

// ---------------------------------------------------------------------------
// Per-call record
// ---------------------------------------------------------------------------

export interface CallRecord {
  /** Which corpus document, or holdout photograph, this call was about. */
  documentId: string;
  /** 1-based repeat index within the run, for the variance estimate. */
  repeat: number;
  /** 1-based attempt, counting retries. */
  attempt: number;

  modelId: ModelId;
  thinkingLevel: string;
  mediaResolution: string;
  seed: number;

  promptHash: string;
  schemaHash: string | null;

  tokens: TokenCounts;
  /** Computed from `tokens` and the price row in effect, never estimated. */
  costUsd: number;

  finishReason: string | undefined;
  outcome: CallOutcome;

  /**
   * Request duration excluding any rate-limit backoff we introduced, so the
   * published latency series measures the model rather than our own queueing.
   */
  modelLatencyMs: number;
  /** Total wall clock including our backoff, kept as a separate series. */
  wallClockMs: number;
  /** True when this call followed a 429 and is excluded from the latency series. */
  afterRateLimit: boolean;

  /**
   * Which canary value came back, or null when the field was absent or held
   * something else. Null on a constrained run means the grammar was not
   * applied and the run's accuracy figures are not from a constrained
   * generation.
   */
  canary: string | null;

  /** Set when the call escalated to the strong model, with the reasons. */
  escalatedFrom?: ModelId;
  escalationReasons?: readonly string[];

  error?: string;
}

// ---------------------------------------------------------------------------
// Provenance
// ---------------------------------------------------------------------------

/**
 * The header every file in `docs/evidence/` carries.
 *
 * Reproduction commands have a shelf life — a model id can be retired and a
 * price can change — so the header records what was true when the numbers were
 * taken rather than implying they can be replayed forever.
 */
export interface RunProvenance {
  /** The extractor version this run measured: `majority-class`, `v0`, `v1`, ... */
  version: string;
  /** ISO timestamp the run started. */
  startedAt: string;
  /** Hash of the frozen provider profile, including its price table. */
  profileHash: string;
  /** Hash of the committed corpus manifest. */
  corpusHash: string;
  /** Hash of the rendered prompt template, before per-document substitution. */
  promptHash: string;
  /** Hash of the sanitised wire schema, or null for a version that sends none. */
  schemaHash: string | null;
  /** Documents in the run. */
  n: number;
  /** Repeats per document. */
  repeats: number;
  /**
   * In-flight calls. Published alongside latency, because a latency figure
   * without its concurrency is not interpretable.
   */
  concurrency: number;
  /** The date the price table was read, not the date the provider changed it. */
  priceAsOf: string;
  /** Which price row the cost column used. */
  priceEffectiveFrom: string;
  /** The pinned model, or the routing pair for a routed version. */
  models: readonly ModelId[];
  thinkingLevel: string;
  mediaResolution: string;
  seed: number;
  /** Harness spend ceiling in force, so a truncated run is visible as such. */
  spendCeilingUsd: number;
  /** Set when the run was stopped by the spend guard rather than completing. */
  abortedBySpendGuard?: boolean;
  /** Node and SDK versions, because both have changed behaviour under one id. */
  nodeVersion: string;
  sdkVersion: string;
  /** ICU build, because the Hijri calendar and Intl numbering come from it. */
  icuVersion: string;
}

export interface RunRecord {
  provenance: RunProvenance;
  calls: readonly CallRecord[];
}

/**
 * The fields of the provenance header that must all be present for a number to
 * be publishable. Asserted by a test on anything written to `docs/evidence/`.
 */
export const REQUIRED_PROVENANCE_FIELDS: readonly (keyof RunProvenance)[] = [
  'version',
  'startedAt',
  'profileHash',
  'corpusHash',
  'promptHash',
  'n',
  'repeats',
  'concurrency',
  'priceAsOf',
  'priceEffectiveFrom',
  'models',
  'thinkingLevel',
  'mediaResolution',
  'seed',
  'spendCeilingUsd',
  'nodeVersion',
  'sdkVersion',
  'icuVersion',
];

export function missingProvenanceFields(p: Partial<RunProvenance>): string[] {
  return REQUIRED_PROVENANCE_FIELDS.filter((f) => p[f] === undefined || p[f] === null).map(String);
}
