/**
 * The frozen provider profile.
 *
 * Everything about a model provider moves — ids, prices, which parameters are
 * honoured, which are silently ignored. A number published without the exact
 * configuration that produced it is not reconstructable, so this file is the
 * configuration, it is committed, and its hash goes into every eval run
 * record. Changing anything here changes the hash, which means a results row
 * cannot silently acquire a different meaning.
 *
 * Every field below was read from live documentation or from the installed
 * `@google/genai` type definitions on the stamped observation date. Where the
 * provider's own pages disagreed with each other, that is noted rather than
 * resolved in our favour.
 */

export const PROFILE_OBSERVED_AT = '2026-11-16';

/**
 * The provider publishes no "last updated" date on its models, pricing or
 * rate-limit pages — not in the rendered HTML and not in the raw markdown
 * variants. So this is an *observation* date, not a publication date, and the
 * distinction is stated wherever the price column appears.
 */
export const PROFILE_DATE_CAVEAT =
  'Observation date. The provider publishes no last-updated stamp on its models or pricing pages, so this records when we read them, not when they changed.';

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

export type ThinkingLevel = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH' | 'XHIGH';

export interface PriceRow {
  /** ISO date this price takes effect. The first row is the observed price. */
  effectiveFrom: string;
  inputPerMTokUsd: number;
  /** Thinking tokens bill at this rate too; they are output tokens. */
  outputPerMTokUsd: number;
  cachedInputPerMTokUsd: number;
  /**
   * Explicit-cache storage, billed per million tokens per wall-clock hour for
   * the declared TTL whether or not anything reads it. Null where the model
   * does not support explicit caching, so there is no storage line.
   */
  cacheStoragePerMTokHourUsd: number | null;
  /** Non-null when the provider has announced this row in advance. */
  note?: string;
}

export interface ModelProfile {
  /** The exact string passed as `model`. Never an alias. */
  id: string;
  role: 'strong' | 'cheap';
  inputTokenLimit: number;
  outputTokenLimit: number;
  thinkingLevels: readonly ThinkingLevel[];
  /** Which caching mechanisms the provider says this model supports. */
  caching: 'implicit-only' | 'implicit-and-explicit';
  batchSupported: boolean;
  /** Prices in effect order; `priceAt` picks the applicable row. */
  prices: readonly PriceRow[];
  /** Announced retirement window, if the provider has published one. */
  retirement: string | null;
}

export const MODELS = {
  'gemini-4-hydrogen': {
    id: 'gemini-4-hydrogen',
    role: 'strong',
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
    thinkingLevels: ['LOW', 'MEDIUM', 'HIGH', 'XHIGH'],
    // Explicit caching is rejected on the whole Gemini 4 family:
    // "Explicit caching is not supported for Gemini 4 models; Gemini 4 models
    // use implicit caching by default." This is why Phase 7's caching section
    // is a measurement rather than an optimisation.
    caching: 'implicit-only',
    batchSupported: true,
    prices: [
      {
        effectiveFrom: PROFILE_OBSERVED_AT,
        inputPerMTokUsd: 1.5,
        outputPerMTokUsd: 7.5,
        cachedInputPerMTokUsd: 0.075,
        cacheStoragePerMTokHourUsd: null,
        note: 'Flat across the full 1M context; no prompt-size tier and no modality split. No price change announced.',
      },
    ],
    retirement: null,
  },
  'gemini-3.5-flash-lite': {
    id: 'gemini-3.5-flash-lite',
    role: 'cheap',
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
    thinkingLevels: ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'],
    caching: 'implicit-and-explicit',
    batchSupported: true,
    prices: [
      {
        effectiveFrom: PROFILE_OBSERVED_AT,
        inputPerMTokUsd: 0.3,
        outputPerMTokUsd: 2.5,
        cachedInputPerMTokUsd: 0.03,
        // The pricing page lists no explicit cache-storage row for this model.
        // Recorded as unknown rather than guessed from the 3.1 Flash-Lite row.
        cacheStoragePerMTokHourUsd: null,
        note: 'Input price covers text, image, video and audio alike; no image premium. No price change announced.',
      },
    ],
    retirement: null,
  },
} as const satisfies Record<string, ModelProfile>;

export type ModelId = keyof typeof MODELS;

export const STRONG_MODEL: ModelId = 'gemini-4-hydrogen';
export const CHEAP_MODEL: ModelId = 'gemini-3.5-flash-lite';

/**
 * The one thinking level both pinned models accept.
 *
 * `gemini-4-hydrogen` rejects `MINIMAL`, and `gemini-3.5-flash-lite` defaults
 * to it. Pinning `LOW` everywhere means Phase 7's escalation changes the model
 * and nothing else — otherwise routing would change model *and* thinking floor
 * in one step, which is the bundled-intervention problem recurring inside the
 * routing design.
 */
export const PINNED_THINKING_LEVEL: ThinkingLevel = 'LOW';

// ---------------------------------------------------------------------------
// The profile
// ---------------------------------------------------------------------------

export interface ProviderProfile {
  providerId: 'google-gemini-developer-api';
  /** The SDK version, pinned exactly. 11 releases shipped in the 6 weeks to 3.3.0. */
  sdkVersion: string;
  /**
   * `v1beta` rather than the SDK 3.x default of `v1`.
   *
   * Per-`Part` media resolution and the `cachedContents` surface are
   * documented against v1beta, and SDK 3.0.0 changed the default from v1beta
   * to v1 — a silent endpoint change across a major bump. Pinning it means the
   * endpoint is a recorded property of the run rather than an SDK default.
   */
  apiVersion: 'v1beta';
  /**
   * The legacy surface, chosen deliberately: explicit context caching and the
   * Batch API exist only here, and Phase 7 and Phase 9 need both.
   */
  apiSurface: 'generateContent';
  /** `responseJsonSchema`, not `responseSchema`. See the sanitiser. */
  schemaDialect: 'responseJsonSchema';
  thinkingLevel: ThinkingLevel;
  mediaResolution: 'MEDIA_RESOLUTION_LOW' | 'MEDIA_RESOLUTION_MEDIUM' | 'MEDIA_RESOLUTION_HIGH';
  /**
   * Shared ceiling across thinking *and* output. Sized with headroom: the
   * output itself is ~13 scalars and a 12-entry box map, so nearly all of this
   * is thinking budget. Hitting it mid-reasoning returns empty output with
   * `finishReason: MAX_TOKENS`, which reads as a parse failure and would
   * corrupt the one metric meant to be clean.
   */
  maxOutputTokens: number;
  /**
   * Recorded, not relied upon. The SDK's own words: the model "makes a best
   * effort to provide the same response for repeated requests". Reproducibility
   * is not guaranteed, which is why variance is measured rather than assumed.
   */
  seed: number;
  /**
   * No `temperature`, `topP`, `topK`, `candidateCount`, `presencePenalty` or
   * `frequencyPenalty` is sent. They are documented as silently ignored on the
   * current model generation, unsupported, or hard errors; putting a value in
   * this profile that the provider discards would describe a run that did not
   * happen.
   */
  samplingParams: 'none';
  serviceTier: 'standard';
  observedAt: string;
  dateCaveat: string;
  models: typeof MODELS;
}

export const PROVIDER_PROFILE: ProviderProfile = {
  providerId: 'google-gemini-developer-api',
  sdkVersion: '3.3.0',
  apiVersion: 'v1beta',
  apiSurface: 'generateContent',
  schemaDialect: 'responseJsonSchema',
  thinkingLevel: PINNED_THINKING_LEVEL,
  // The provider's own recommendation is HIGH for standalone images and MEDIUM
  // for PDFs. These are page images, so HIGH. Phase 6 runs a render-DPI pilot
  // against this setting, because the per-image token cost is a fixed budget
  // per resolution tier and is therefore flat in DPI while legibility is not.
  mediaResolution: 'MEDIA_RESOLUTION_HIGH',
  maxOutputTokens: 32_768,
  seed: 20_261_116,
  samplingParams: 'none',
  serviceTier: 'standard',
  observedAt: PROFILE_OBSERVED_AT,
  dateCaveat: PROFILE_DATE_CAVEAT,
  models: MODELS,
};

/**
 * Per-image token budgets for the pinned resolution tier.
 *
 * Recorded as a known contradiction rather than a fact: the provider's
 * media-resolution page gives fixed per-image budgets for Gemini 3 and 4
 * (LOW 280 / MEDIUM 560 / HIGH 1120, default 1120), while its
 * image-understanding page still describes 258 tokens per 768x768 tile with no
 * model qualifier. No page reconciles the two. The harness therefore does not
 * cost from either: it computes cost from `usageMetadata` returned by the call.
 * These numbers exist only to sanity-check the returned counts and to flag a
 * run where they diverge wildly from expectation.
 */
export const EXPECTED_IMAGE_TOKENS = {
  MEDIA_RESOLUTION_LOW: 280,
  MEDIA_RESOLUTION_MEDIUM: 560,
  MEDIA_RESOLUTION_HIGH: 1120,
} as const;

/** The implicit-cache minimum prefix for both pinned models, in tokens. */
export const IMPLICIT_CACHE_MIN_TOKENS = 4096;

// ---------------------------------------------------------------------------
// Cost
// ---------------------------------------------------------------------------

/**
 * Token counts as the provider reports them.
 *
 * An absent field is zero, never missing. `cachedContentTokenCount` is omitted
 * entirely rather than set to 0 when nothing cached, and
 * `candidatesTokenCount` has been observed absent on a truncated response — so
 * a `=== 0` check or a `??` that falls through to `undefined` turns a real
 * reading into a hole in the cost column.
 */
export interface TokenCounts {
  promptTokenCount: number;
  candidatesTokenCount: number;
  thoughtsTokenCount: number;
  cachedContentTokenCount: number;
  toolUsePromptTokenCount: number;
  totalTokenCount: number;
}

export function emptyTokenCounts(): TokenCounts {
  return {
    promptTokenCount: 0,
    candidatesTokenCount: 0,
    thoughtsTokenCount: 0,
    cachedContentTokenCount: 0,
    toolUsePromptTokenCount: 0,
    totalTokenCount: 0,
  };
}

export function priceAt(model: ModelProfile, onDate: string): PriceRow {
  let chosen = model.prices[0];
  if (chosen === undefined) throw new Error(`model ${model.id} has no price rows`);
  for (const row of model.prices) {
    if (row.effectiveFrom <= onDate && row.effectiveFrom >= chosen.effectiveFrom) chosen = row;
  }
  return chosen;
}

export interface CostBreakdown {
  inputUsd: number;
  cachedInputUsd: number;
  outputUsd: number;
  totalUsd: number;
  priceEffectiveFrom: string;
}

/**
 * Cost computed from recorded tokens, never estimated.
 *
 * Two accounting details that are easy to get wrong and both change the number:
 *
 * - `promptTokenCount` is **cache-inclusive** — "when cached_content is set,
 *   this is still the total effective prompt size". Billable uncached input is
 *   therefore `promptTokenCount - cachedContentTokenCount`; adding the two
 *   would double-count.
 * - `thoughtsTokenCount` is **additive** to `candidatesTokenCount`, not
 *   contained in it, and thinking tokens bill at the output rate. Omitting
 *   them understates cost by whatever the model spent reasoning, which at
 *   thinking level LOW is still the larger half on a short extraction.
 */
export function computeCost(
  modelId: ModelId,
  tokens: TokenCounts,
  onDate: string = PROFILE_OBSERVED_AT,
): CostBreakdown {
  const row = priceAt(MODELS[modelId], onDate);
  const uncachedInput = Math.max(0, tokens.promptTokenCount - tokens.cachedContentTokenCount);
  const billableOutput = tokens.candidatesTokenCount + tokens.thoughtsTokenCount;

  const inputUsd = ((uncachedInput + tokens.toolUsePromptTokenCount) / 1e6) * row.inputPerMTokUsd;
  const cachedInputUsd = (tokens.cachedContentTokenCount / 1e6) * row.cachedInputPerMTokUsd;
  const outputUsd = (billableOutput / 1e6) * row.outputPerMTokUsd;

  return {
    inputUsd,
    cachedInputUsd,
    outputUsd,
    totalUsd: inputUsd + cachedInputUsd + outputUsd,
    priceEffectiveFrom: row.effectiveFrom,
  };
}

/**
 * The escalation rate above which cheap-first routing costs more than always
 * using the strong model.
 *
 * With `c` the cheap-model cost per document, `s` the strong-model cost, and
 * `r` the fraction of documents escalated, routing costs `c + r*s` because an
 * escalated document pays for both calls. That is cheaper than `s` exactly
 * when `r < (s - c) / s`. Published in the README beside the measured rate,
 * because a routing section without its breakeven is an unfalsifiable claim.
 */
export function escalationBreakeven(cheapUsd: number, strongUsd: number): number {
  if (strongUsd <= 0) return 0;
  return (strongUsd - cheapUsd) / strongUsd;
}
