import type { CallOutcome } from '../run-record.ts';

/**
 * A model-API failure is an **expected condition**, not an exception.
 *
 * Every failure mode here is something that will happen during a 200-document
 * sweep, so each gets a type and an outcome class rather than being collapsed
 * into a generic error. The service surfaces these as typed errors too, never
 * a bare 500.
 */

export class ProviderError extends Error {
  readonly outcome: CallOutcome;
  readonly retryable: boolean;
  readonly status: number | undefined;

  constructor(
    message: string,
    options: { outcome: CallOutcome; retryable: boolean; status?: number; cause?: unknown },
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.outcome = options.outcome;
    this.retryable = options.retryable;
    this.status = options.status;
  }
}

/**
 * A 429.
 *
 * **Not necessarily a quota problem.** Three different things surface as a
 * 429 on this API and the payload does not reliably distinguish them: the
 * requests-per-minute or tokens-per-minute limit; a **rolling ten-minute
 * dollar cap** that applies independently of throughput; and, during at least
 * one provider-wide incident, a global outage that presented as 429 to
 * pay-as-you-go customers while provisioned customers saw 503.
 *
 * So retrying harder is not always the answer, and the harness records the
 * ambiguity rather than asserting a cause it cannot know.
 */
export class RateLimitedError extends ProviderError {
  readonly retryAfterMs: number | undefined;

  constructor(message: string, retryAfterMs?: number, cause?: unknown) {
    super(message, { outcome: 'rate_limited', retryable: true, status: 429, cause });
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * The request exceeded our own per-run spend ceiling.
 *
 * Distinct from a provider-side cap: this one is ours, it is enforced from the
 * same recorded tokens the cost column uses, and it aborts rather than
 * throttling.
 */
export class SpendCappedError extends ProviderError {
  constructor(message: string, cause?: unknown) {
    super(message, { outcome: 'spend_capped', retryable: false, cause });
  }
}

/**
 * The request timed out on our side.
 *
 * Worth being precise about what this does and does not mean: the abort is
 * **client-side only**. It stops us reading the response; it does not cancel
 * generation and it does not stop the tokens being billed. A timeout is
 * therefore its own outcome class and its own line in the cost reconciliation,
 * not a silent zero.
 */
export class TimeoutError extends ProviderError {
  readonly timeoutMs: number;

  constructor(timeoutMs: number, cause?: unknown) {
    super(
      `request exceeded ${timeoutMs}ms. The abort is client-side: generation may have continued and been billed.`,
      { outcome: 'timeout', retryable: true, cause },
    );
    this.timeoutMs = timeoutMs;
  }
}

/**
 * The provider rejected the schema before generating anything.
 *
 * A pre-flight problem, fixed by the sanitiser, not by a retry loop. The
 * rejection is a bare `Request contains an invalid argument` naming no field,
 * so this error carries the schema hash to make it traceable.
 */
export class SchemaRejectedError extends ProviderError {
  readonly schemaHash: string;

  constructor(message: string, schemaHash: string, cause?: unknown) {
    super(
      `${message}\nThe provider names no field in this rejection. The schema hash is ${schemaHash}; ` +
        'check it against the budget assertions in packages/schema/src/sanitise.ts. Retrying will not help.',
      { outcome: 'schema_rejected', retryable: false, status: 400, cause },
    );
    this.schemaHash = schemaHash;
  }
}

/** Transport, DNS, TLS, or a 5xx. Retryable, and distinct from a refusal. */
export class TransportError extends ProviderError {
  constructor(message: string, status?: number, cause?: unknown) {
    super(message, {
      outcome: 'transport_error',
      retryable: true,
      ...(status === undefined ? {} : { status }),
      cause,
    });
  }
}

/**
 * The model declined to answer.
 *
 * Kept separate from an empty response, because a refusal counted as a
 * successful empty extraction is a real bug with a real precedent. Refusals on
 * non-English content are their own plausible and measurable class, which
 * matters on a corpus that is half Arabic.
 */
export class RefusedError extends ProviderError {
  readonly finishReason: string;

  constructor(finishReason: string, isLanguageRefusal: boolean) {
    super(`the model declined to answer: ${finishReason}`, {
      outcome: isLanguageRefusal ? 'language_refusal' : 'refused',
      retryable: false,
    });
    this.finishReason = finishReason;
  }
}

/**
 * Classify a thrown value from the SDK.
 *
 * Deliberately switches on status codes rather than `instanceof ApiError`.
 * The SDK's bundler inlines its error classes per entry point, so an
 * `instanceof` check is silently false across the ESM/CJS boundary — retry
 * logic branching on it would quietly stop retrying.
 */
export function classifyThrown(error: unknown, schemaHash: string | null): ProviderError {
  if (error instanceof ProviderError) return error;

  const status = extractStatus(error);
  const message = error instanceof Error ? error.message : String(error);

  if (status === 429) return new RateLimitedError(message, extractRetryAfterMs(error), error);
  if (status === 400) {
    if (schemaHash !== null && /schema|invalid argument|INVALID_ARGUMENT/i.test(message)) {
      return new SchemaRejectedError(message, schemaHash, error);
    }
    return new ProviderError(message, { outcome: 'other', retryable: false, status: 400 });
  }
  if (status !== undefined && status >= 500) return new TransportError(message, status, error);

  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    // `AbortSignal.timeout()` collapses a timeout into a generic "operation
    // was aborted" on some paths, so the name alone cannot always separate a
    // timeout from a deliberate cancel. The caller knows which it issued.
    return new TimeoutError(0, error);
  }

  return new TransportError(message, status, error);
}

function extractStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const record = error as Record<string, unknown>;
  for (const key of ['status', 'statusCode', 'code']) {
    const value = record[key];
    if (typeof value === 'number' && value >= 100 && value < 600) return value;
  }
  const nested = record['response'];
  if (typeof nested === 'object' && nested !== null) {
    const status = (nested as Record<string, unknown>)['status'];
    if (typeof status === 'number') return status;
  }
  // The SDK sometimes only puts the status in the message text.
  const message = typeof record['message'] === 'string' ? record['message'] : '';
  const match = /\b(4\d{2}|5\d{2})\b/.exec(message);
  return match === null ? undefined : Number(match[1]);
}

function extractRetryAfterMs(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const headers = (error as Record<string, unknown>)['headers'];
  if (typeof headers !== 'object' || headers === null) return undefined;
  const value = (headers as Record<string, unknown>)['retry-after'];
  if (typeof value === 'string') {
    const seconds = Number.parseFloat(value);
    if (Number.isFinite(seconds)) return seconds * 1000;
  }
  return undefined;
}
