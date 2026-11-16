import { describe, expect, it } from 'vitest';
import { canonicalJson } from './canonical-json.ts';
import {
  CHEAP_MODEL,
  computeCost,
  emptyTokenCounts,
  escalationBreakeven,
  MODELS,
  PINNED_THINKING_LEVEL,
  priceAt,
  PROVIDER_PROFILE,
  STRONG_MODEL,
  type ModelId,
} from './provider-profile.ts';

describe('model pinning', () => {
  it('pins exact ids with no alias and no preview suffix', () => {
    // Alias builds change on two weeks' notice, and a preview id can change
    // behaviour under the same string. Either would make an earlier row of the
    // results table describe a model that no longer exists.
    for (const id of Object.keys(MODELS) as ModelId[]) {
      expect(id).not.toContain('latest');
      expect(id).not.toContain('preview');
      expect(MODELS[id].id).toBe(id);
    }
  });

  it('avoids the deprecated 2.5 family entirely', () => {
    // Those ids auto-reroute on 2026-12-01 to a different model at different
    // prices, which would silently rewrite the cost column.
    for (const id of Object.keys(MODELS)) expect(id.startsWith('gemini-2.5')).toBe(false);
  });

  it('has one strong and one cheap model', () => {
    expect(MODELS[STRONG_MODEL].role).toBe('strong');
    expect(MODELS[CHEAP_MODEL].role).toBe('cheap');
  });

  it('pins a thinking level both models accept, so escalation changes only the model', () => {
    expect(MODELS[STRONG_MODEL].thinkingLevels).toContain(PINNED_THINKING_LEVEL);
    expect(MODELS[CHEAP_MODEL].thinkingLevels).toContain(PINNED_THINKING_LEVEL);
  });

  it('would have bundled two interventions had it used each model default', () => {
    // The strong model rejects MINIMAL and the cheap one defaults to it, so
    // letting both run at their defaults changes model *and* thinking floor in
    // the same step.
    expect(MODELS[STRONG_MODEL].thinkingLevels).not.toContain('MINIMAL');
    expect(MODELS[CHEAP_MODEL].thinkingLevels).toContain('MINIMAL');
  });

  it('is cheaper on the cheap model on both input and output', () => {
    const strong = priceAt(MODELS[STRONG_MODEL], PROVIDER_PROFILE.observedAt);
    const cheap = priceAt(MODELS[CHEAP_MODEL], PROVIDER_PROFILE.observedAt);
    expect(cheap.inputPerMTokUsd).toBeLessThan(strong.inputPerMTokUsd);
    expect(cheap.outputPerMTokUsd).toBeLessThan(strong.outputPerMTokUsd);
  });
});

describe('the price table carries an as-of date', () => {
  it('stamps an observation date and says it is not a publication date', () => {
    expect(PROVIDER_PROFILE.observedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(PROVIDER_PROFILE.dateCaveat).toContain('no last-updated stamp');
  });

  it('picks the row in effect on a given date', () => {
    const model = {
      ...MODELS[STRONG_MODEL],
      prices: [
        {
          effectiveFrom: '2026-01-01',
          inputPerMTokUsd: 1,
          outputPerMTokUsd: 2,
          cachedInputPerMTokUsd: 0.1,
          cacheStoragePerMTokHourUsd: null,
        },
        {
          effectiveFrom: '2027-01-01',
          inputPerMTokUsd: 2,
          outputPerMTokUsd: 4,
          cachedInputPerMTokUsd: 0.2,
          cacheStoragePerMTokHourUsd: null,
        },
      ],
    };
    expect(priceAt(model, '2026-06-01').inputPerMTokUsd).toBe(1);
    expect(priceAt(model, '2027-06-01').inputPerMTokUsd).toBe(2);
  });
});

describe('cost is computed from recorded tokens', () => {
  it('does not double-count cached input, which promptTokenCount already includes', () => {
    const tokens = {
      ...emptyTokenCounts(),
      promptTokenCount: 10_000,
      cachedContentTokenCount: 4_000,
      candidatesTokenCount: 1_000,
    };
    const cost = computeCost(STRONG_MODEL, tokens);
    // 6000 uncached at $1.50/1M, 4000 cached at $0.075/1M, 1000 out at $7.50/1M.
    expect(cost.inputUsd).toBeCloseTo((6_000 / 1e6) * 1.5, 12);
    expect(cost.cachedInputUsd).toBeCloseTo((4_000 / 1e6) * 0.075, 12);
    expect(cost.outputUsd).toBeCloseTo((1_000 / 1e6) * 7.5, 12);
  });

  it('bills thinking tokens as output, additively to candidate tokens', () => {
    // thoughtsTokenCount is additive to candidatesTokenCount, not contained in
    // it. Omitting it understates cost by whatever the model spent reasoning.
    const withThinking = computeCost(STRONG_MODEL, {
      ...emptyTokenCounts(),
      promptTokenCount: 1_000,
      candidatesTokenCount: 500,
      thoughtsTokenCount: 2_000,
    });
    const withoutThinking = computeCost(STRONG_MODEL, {
      ...emptyTokenCounts(),
      promptTokenCount: 1_000,
      candidatesTokenCount: 500,
    });
    expect(withThinking.outputUsd).toBeCloseTo((2_500 / 1e6) * 7.5, 12);
    expect(withThinking.totalUsd).toBeGreaterThan(withoutThinking.totalUsd);
  });

  it('treats absent counts as zero rather than as holes in the cost column', () => {
    const cost = computeCost(STRONG_MODEL, emptyTokenCounts());
    expect(cost.totalUsd).toBe(0);
    expect(Number.isFinite(cost.totalUsd)).toBe(true);
  });

  it('never produces a negative uncached input count if the provider over-reports cache', () => {
    const cost = computeCost(STRONG_MODEL, {
      ...emptyTokenCounts(),
      promptTokenCount: 100,
      cachedContentTokenCount: 500,
    });
    expect(cost.inputUsd).toBe(0);
  });
});

describe('escalation breakeven', () => {
  it('is the fraction above which routing costs more than always using the strong model', () => {
    // Routing costs c + r*s because an escalated document pays twice; that
    // beats s exactly when r < (s - c)/s.
    expect(escalationBreakeven(1, 10)).toBeCloseTo(0.9, 12);
    expect(escalationBreakeven(5, 10)).toBeCloseTo(0.5, 12);
  });

  it('is zero when the cheap model is not actually cheaper', () => {
    expect(escalationBreakeven(10, 10)).toBe(0);
  });

  it('agrees with a direct computation at the breakeven point', () => {
    const cheap = 0.002;
    const strong = 0.01;
    const r = escalationBreakeven(cheap, strong);
    expect(cheap + r * strong).toBeCloseTo(strong, 12);
  });
});

describe('the profile is hashable', () => {
  it('serialises identically regardless of key insertion order', () => {
    const a = canonicalJson({ b: 1, a: { d: 2, c: 3 } });
    const b = canonicalJson({ a: { c: 3, d: 2 }, b: 1 });
    expect(a).toBe(b);
  });

  it('preserves array order, which is meaningful for propertyOrdering', () => {
    expect(canonicalJson(['b', 'a'])).toBe('["b","a"]');
  });

  it('produces a stable hash input for the whole profile', () => {
    expect(canonicalJson(PROVIDER_PROFILE)).toBe(canonicalJson(PROVIDER_PROFILE));
  });
});

describe('inference knobs are frozen and explained', () => {
  it('sends no sampling parameters', () => {
    // They are documented as silently ignored on the current model generation.
    // Recording a value the provider discards would describe a run that did
    // not happen.
    expect(PROVIDER_PROFILE.samplingParams).toBe('none');
  });

  it('leaves headroom above the output the schema can produce', () => {
    expect(PROVIDER_PROFILE.maxOutputTokens).toBeGreaterThanOrEqual(32_768);
    expect(PROVIDER_PROFILE.maxOutputTokens).toBeLessThanOrEqual(
      MODELS[STRONG_MODEL].outputTokenLimit,
    );
  });

  it('pins the API version rather than inheriting an SDK default that changed in 3.0.0', () => {
    expect(PROVIDER_PROFILE.apiVersion).toBe('v1beta');
  });

  it('records the schema dialect actually sent', () => {
    expect(PROVIDER_PROFILE.schemaDialect).toBe('responseJsonSchema');
  });
});
