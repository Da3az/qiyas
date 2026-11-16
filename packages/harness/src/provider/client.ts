import { GoogleGenAI, MediaResolution, ThinkingLevel } from '@google/genai';
import {
  computeCost,
  emptyTokenCounts,
  PROVIDER_PROFILE,
  type ModelId,
  type TokenCounts,
} from '@qiyas/schema';
import { env, requireApiKey } from '../env.ts';
import { classifyThrown, RefusedError, TimeoutError, type ProviderError } from './errors.ts';
import { classifyFinish, type CallOutcome } from '../run-record.ts';

/**
 * The only place in this repository that calls a real model.
 *
 * Everything the research turned up about how this API fails in production is
 * encoded here rather than written down somewhere and forgotten.
 */

export interface GenerateRequest {
  modelId: ModelId;
  /** Text part of the prompt. */
  prompt: string;
  /**
   * Page image, sent inline rather than through the Files API.
   *
   * Inline because these pages are well under the request size limit, and
   * because both the Files API (48-hour retention, re-upload required) and
   * presigned URLs (two open maintainer-reproduced issues, one measured at a
   * 30% failure rate) add a failure mode this workload does not need.
   *
   * Optional: the judge compares two strings and sends no image at all.
   */
  image?: { data: Buffer; mimeType: string } | undefined;
  /** Sanitised wire schema, or null for the version that sends none. */
  schema: Record<string, unknown> | null;
  schemaHash: string | null;
}

export interface GenerateResult {
  /** The text the model produced, or null when it produced none. */
  text: string | null;
  finishReason: string | undefined;
  outcome: CallOutcome;
  tokens: TokenCounts;
  costUsd: number;
  /** Request duration excluding any backoff we introduced. */
  modelLatencyMs: number;
  attempt: number;
  /** True when at least one attempt was rate-limited. */
  afterRateLimit: boolean;
  modelVersion: string | undefined;
}

export interface ClientOptions {
  timeoutMs?: number;
  maxAttempts?: number;
  /** Injected in tests so backoff does not actually sleep. */
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_MAX_ATTEMPTS = 4;

/**
 * The frozen profile stores plain strings; the SDK wants its own enums.
 *
 * Mapped explicitly rather than cast, so that a profile value the SDK does not
 * recognise is a compile error here instead of a request the provider silently
 * ignores. `MINIMAL` appears in the SDK enum but is rejected by the pinned
 * strong model, which is why the profile pins `LOW` — the one level both
 * models accept.
 */
const THINKING_LEVELS: Readonly<Record<string, ThinkingLevel>> = {
  MINIMAL: ThinkingLevel.MINIMAL,
  LOW: ThinkingLevel.LOW,
  MEDIUM: ThinkingLevel.MEDIUM,
  HIGH: ThinkingLevel.HIGH,
  XHIGH: ThinkingLevel.XHIGH,
};

const MEDIA_RESOLUTIONS: Readonly<Record<string, MediaResolution>> = {
  MEDIA_RESOLUTION_LOW: MediaResolution.MEDIA_RESOLUTION_LOW,
  MEDIA_RESOLUTION_MEDIUM: MediaResolution.MEDIA_RESOLUTION_MEDIUM,
  MEDIA_RESOLUTION_HIGH: MediaResolution.MEDIA_RESOLUTION_HIGH,
};

function thinkingLevel(): ThinkingLevel {
  const level = THINKING_LEVELS[PROVIDER_PROFILE.thinkingLevel];
  if (level === undefined) {
    throw new Error(`the SDK does not know thinking level ${PROVIDER_PROFILE.thinkingLevel}`);
  }
  return level;
}

function mediaResolution(): MediaResolution {
  const resolution = MEDIA_RESOLUTIONS[PROVIDER_PROFILE.mediaResolution];
  if (resolution === undefined) {
    throw new Error(`the SDK does not know media resolution ${PROVIDER_PROFILE.mediaResolution}`);
  }
  return resolution;
}

export class ProviderClient {
  readonly #ai: GoogleGenAI;
  readonly #timeoutMs: number;
  readonly #maxAttempts: number;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(options: ClientOptions = {}) {
    // Throws when QIYAS_NO_NETWORK is set, which is how the unit suite is
    // prevented from ever reaching a model.
    const apiKey = requireApiKey('the extraction harness');
    this.#ai = new GoogleGenAI({
      apiKey,
      // Pinned rather than inherited. SDK 3.0.0 changed the default from
      // v1beta to v1, which silently moves the endpoint across a major bump,
      // and per-part media resolution and the caching surface are documented
      // against v1beta.
      httpOptions: { apiVersion: PROVIDER_PROFILE.apiVersion },
    });
    this.#timeoutMs = options.timeoutMs ?? env().QIYAS_REQUEST_TIMEOUT_MS;
    this.#maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    let afterRateLimit = false;
    let lastError: ProviderError | null = null;

    for (let attempt = 1; attempt <= this.#maxAttempts; attempt += 1) {
      try {
        return { ...(await this.#attempt(request)), attempt, afterRateLimit };
      } catch (thrown) {
        const error = classifyThrown(thrown, request.schemaHash);
        lastError = error;
        if (error.outcome === 'rate_limited') afterRateLimit = true;
        if (!error.retryable || attempt === this.#maxAttempts) throw error;

        // Exponential backoff with full jitter, honouring Retry-After when
        // the provider sends one. Jitter matters at concurrency: without it
        // every in-flight request retries in lockstep and re-triggers the
        // same limit.
        const base = Math.min(30_000, 500 * 2 ** (attempt - 1));
        const retryAfter =
          error.outcome === 'rate_limited' && 'retryAfterMs' in error
            ? ((error as { retryAfterMs?: number }).retryAfterMs ?? 0)
            : 0;
        await this.#sleep(Math.max(retryAfter, Math.random() * base));
      }
    }

    throw lastError ?? new Error('unreachable: retry loop exited without a result');
  }

  async #attempt(
    request: GenerateRequest,
  ): Promise<Omit<GenerateResult, 'attempt' | 'afterRateLimit'>> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.#timeoutMs);
    const started = performance.now();

    try {
      const response = await this.#ai.models.generateContent({
        model: request.modelId,
        contents: [
          {
            role: 'user',
            parts: [
              // Image first, prompt second. The provider's own guidance for a
              // single image with text is to place the text part after the
              // image.
              ...(request.image === undefined
                ? []
                : [
                    {
                      inlineData: {
                        data: request.image.data.toString('base64'),
                        mimeType: request.image.mimeType,
                      },
                    },
                  ]),
              { text: request.prompt },
            ],
          },
        ],
        config: {
          // Shared ceiling across thinking and output. Sized with headroom:
          // hitting it mid-reasoning returns empty output with
          // finishReason MAX_TOKENS, which reads exactly like a parse failure.
          maxOutputTokens: PROVIDER_PROFILE.maxOutputTokens,
          // thinkingLevel only. Sending thinkingBudget as well returns a 400
          // on Gemini 4.
          thinkingConfig: { thinkingLevel: thinkingLevel() },
          mediaResolution: mediaResolution(),
          seed: PROVIDER_PROFILE.seed,
          // No temperature, topP, topK, candidateCount or penalties. They are
          // documented as silently ignored on this model generation,
          // unsupported, or hard errors.
          ...(request.schema === null
            ? {}
            : {
                responseMimeType: 'application/json',
                // responseJsonSchema, not responseSchema: the latter takes an
                // OpenAPI proto subset that rejects a nullable type array.
                responseJsonSchema: request.schema,
              }),
          // Must be inside `config`, or the SDK never sees it.
          abortSignal: controller.signal,
        },
      });

      const modelLatencyMs = performance.now() - started;
      const tokens = readTokens(response.usageMetadata);
      const candidate = response.candidates?.[0];
      const finishReason = candidate?.finishReason as string | undefined;

      // Never read `response.text`. It deliberately skips thought parts and
      // returns undefined for a thought-only turn even with a healthy STOP, so
      // diagnosing from it conflates "the model said nothing" with "the
      // accessor filtered everything out".
      const text = extractText(candidate);
      const outcome = classifyFinish(finishReason, text !== null && text.length > 0);

      if (outcome === 'refused' || outcome === 'language_refusal') {
        throw new RefusedError(finishReason ?? 'unknown', outcome === 'language_refusal');
      }

      return {
        text,
        finishReason,
        outcome,
        tokens,
        costUsd: computeCost(request.modelId, tokens).totalUsd,
        modelLatencyMs,
        modelVersion: response.modelVersion,
      };
    } catch (thrown) {
      if (controller.signal.aborted) throw new TimeoutError(this.#timeoutMs, thrown);
      throw thrown;
    } finally {
      clearTimeout(timer);
    }
  }
}

interface CandidateLike {
  content?: { parts?: Array<{ text?: string; thought?: boolean }> } | undefined;
}

/**
 * Pull the answer text out of a candidate, skipping thought parts.
 *
 * Returns null rather than an empty string when there is nothing, because
 * collapsing an empty, blocked or truncated response into `""` is exactly what
 * turns a safety refusal into a successful empty extraction. Empty, blocked
 * and truncated are three distinct outcomes in this codebase, and a lint rule
 * rejects `|| ""` to keep them that way.
 */
export function extractText(candidate: CandidateLike | undefined): string | null {
  const parts = candidate?.content?.parts;
  if (parts === undefined || parts.length === 0) return null;
  const pieces: string[] = [];
  for (const part of parts) {
    if (part.thought === true) continue;
    if (typeof part.text === 'string' && part.text.length > 0) pieces.push(part.text);
  }
  return pieces.length === 0 ? null : pieces.join('');
}

interface UsageLike {
  promptTokenCount?: number | undefined;
  candidatesTokenCount?: number | undefined;
  thoughtsTokenCount?: number | undefined;
  cachedContentTokenCount?: number | undefined;
  toolUsePromptTokenCount?: number | undefined;
  totalTokenCount?: number | undefined;
}

/**
 * Read the token counts, treating every absent field as zero.
 *
 * `cachedContentTokenCount` is omitted entirely rather than set to 0 when
 * nothing cached, and `candidatesTokenCount` has been observed absent on a
 * truncated response — so a `=== 0` check or a `??` falling through to
 * `undefined` turns a real reading into a hole in the cost column.
 */
export function readTokens(usage: UsageLike | undefined): TokenCounts {
  if (usage === undefined) return emptyTokenCounts();
  return {
    promptTokenCount: usage.promptTokenCount ?? 0,
    candidatesTokenCount: usage.candidatesTokenCount ?? 0,
    thoughtsTokenCount: usage.thoughtsTokenCount ?? 0,
    cachedContentTokenCount: usage.cachedContentTokenCount ?? 0,
    toolUsePromptTokenCount: usage.toolUsePromptTokenCount ?? 0,
    totalTokenCount: usage.totalTokenCount ?? 0,
  };
}
