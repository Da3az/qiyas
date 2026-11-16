import { describe, expect, it } from 'vitest';
import { CHEAP_MODEL, PROVIDER_PROFILE, MODELS, STRONG_MODEL } from '@qiyas/schema';
import { V0_NAIVE, V1_CONSTRAINED, V2_LOCALE, V3_ROUTED, VERSIONS, versionById } from './index.ts';

/**
 * One intervention per row.
 *
 * A bundled row attributes nothing, so these tests assert that each version
 * differs from the previous one in exactly one respect. They are the
 * machine-checked version of the claim the README table makes.
 */

describe('v1 changes only the schema', () => {
  it('keeps the same model, normaliser and field descriptions', () => {
    expect(V1_CONSTRAINED.models).toEqual(V0_NAIVE.models);
    expect(V1_CONSTRAINED.normaliser.id).toBe(V0_NAIVE.normaliser.id);
    expect(V1_CONSTRAINED.routes).toBe(V0_NAIVE.routes);
  });

  it('adds a schema where v0 has none', () => {
    expect(V0_NAIVE.schema).toBeNull();
    expect(V0_NAIVE.schemaHash).toBeNull();
    expect(V1_CONSTRAINED.schema).not.toBeNull();
    expect(V1_CONSTRAINED.schemaHash).not.toBeNull();
  });

  it('differs in its output instruction and nothing else in the prompt', () => {
    // The field descriptions are identical; only the sentence about output
    // format changes, because that is what the schema replaces. If the
    // descriptions differed too, part of v1's gain would be a better-worded
    // prompt rather than constrained decoding.
    const descriptions = (prompt: string) => prompt.split('\n\n').slice(0, -1).join('\n\n');
    expect(descriptions(V1_CONSTRAINED.prompt)).toBe(descriptions(V0_NAIVE.prompt));
    expect(V1_CONSTRAINED.prompt).not.toBe(V0_NAIVE.prompt);
    expect(V1_CONSTRAINED.promptHash).not.toBe(V0_NAIVE.promptHash);
  });
});

describe('v2 changes only the normaliser', () => {
  it('sends a byte-identical request to v1', () => {
    // Same prompt, same schema, same model, same knobs. The whole of this
    // row's delta is our own post-processing.
    expect(V2_LOCALE.prompt).toBe(V1_CONSTRAINED.prompt);
    expect(V2_LOCALE.promptHash).toBe(V1_CONSTRAINED.promptHash);
    expect(V2_LOCALE.schemaHash).toBe(V1_CONSTRAINED.schemaHash);
    expect(V2_LOCALE.models).toEqual(V1_CONSTRAINED.models);
  });

  it('switches the normaliser, including the date and currency parsers', () => {
    expect(V1_CONSTRAINED.normaliser.id).toBe('naive');
    expect(V2_LOCALE.normaliser.id).toBe('locale');
    expect(V1_CONSTRAINED.normaliser.dateParser).toBe('iso-only');
    expect(V2_LOCALE.normaliser.dateParser).toBe('locale');
    expect(V1_CONSTRAINED.normaliser.currencyResolution).toBe('code-only');
    expect(V2_LOCALE.normaliser.currencyResolution).toBe('lexicon');
  });
});

describe('v3 changes only which model runs first', () => {
  it('keeps the v2 prompt, schema and normaliser', () => {
    expect(V3_ROUTED.prompt).toBe(V2_LOCALE.prompt);
    expect(V3_ROUTED.schemaHash).toBe(V2_LOCALE.schemaHash);
    expect(V3_ROUTED.normaliser.id).toBe(V2_LOCALE.normaliser.id);
  });

  it('tries the cheap model first and escalates to the strong one', () => {
    expect(V3_ROUTED.models).toEqual([CHEAP_MODEL, STRONG_MODEL]);
    expect(V3_ROUTED.routes).toBe(true);
  });

  it('escalates the model without also moving the thinking floor', () => {
    // Letting each model run at its own default would change model *and*
    // thinking level in one step — the bundled-intervention problem recurring
    // inside the routing design.
    const level = PROVIDER_PROFILE.thinkingLevel;
    expect(MODELS[CHEAP_MODEL].thinkingLevels).toContain(level);
    expect(MODELS[STRONG_MODEL].thinkingLevels).toContain(level);
  });
});

describe('the knobs are frozen from v0, not introduced at v2', () => {
  it('pins every version to the same inference configuration', () => {
    // Freezing them later would make v2 a bundle of "locale handling plus
    // whatever the knobs did", and the knobs are a legitimate intervention on
    // their own.
    for (const version of VERSIONS) {
      expect(version.models.every((m) => m in MODELS)).toBe(true);
    }
    expect(PROVIDER_PROFILE.samplingParams).toBe('none');
    expect(PROVIDER_PROFILE.thinkingLevel).toBe('LOW');
    expect(PROVIDER_PROFILE.mediaResolution).toBe('MEDIA_RESOLUTION_HIGH');
  });
});

describe('the version registry', () => {
  it('lists the versions in table order', () => {
    expect(VERSIONS.map((v) => v.id)).toEqual(['v0', 'v1', 'v2', 'v3']);
  });

  it('gives every version a one-line intervention description', () => {
    for (const version of VERSIONS) {
      expect(version.intervention.length).toBeGreaterThan(10);
    }
  });

  it('looks a version up by id and refuses an unknown one', () => {
    expect(versionById('v2')).toBe(V2_LOCALE);
    expect(() => versionById('v9')).toThrow(RangeError);
  });

  it('gives every version a distinct prompt-or-schema fingerprint', () => {
    // Two versions that differ in neither would be the same row twice.
    const fingerprints = VERSIONS.map(
      (v) => `${v.promptHash}|${v.schemaHash ?? 'none'}|${v.normaliser.id}|${v.models.join(',')}`,
    );
    expect(new Set(fingerprints).size).toBe(VERSIONS.length);
  });
});

describe('the prompt', () => {
  it('states the bounding-box convention rather than relying on a default', () => {
    // The 0-1000 range is documented; the axis order is not.
    expect(V0_NAIVE.prompt).toContain('[ymin, xmin, ymax, xmax]');
    expect(V0_NAIVE.prompt).toContain('ymin is the top edge');
  });

  it('asks for values exactly as printed, in every version', () => {
    // Asking for a normalised value would move the digit conversion and
    // calendar conversion inside the model's own decoding, where it cannot be
    // versioned or attributed to a row.
    for (const version of VERSIONS) {
      expect(version.prompt).toContain('exactly as it appears');
      expect(version.prompt).toContain('Do not convert digits');
    }
  });

  it('allows the model to abstain, in every version', () => {
    // A schema that demands a value is an active incentive to invent one.
    for (const version of VERSIONS) {
      expect(version.prompt).toContain('rather than guessing');
    }
  });

  it('asks every version for bounding boxes, so localisation is comparable', () => {
    for (const version of VERSIONS) {
      expect(version.prompt).toContain('bounding box');
    }
  });
});
