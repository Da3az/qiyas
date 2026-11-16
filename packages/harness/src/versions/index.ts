import {
  buildWireSchema,
  CHEAP_MODEL,
  LOCALE_NORMALISER,
  NAIVE_NORMALISER,
  STRONG_MODEL,
  type ModelId,
  type Normaliser,
} from '@qiyas/schema';
import { hashValue } from '../hash.ts';
import { parseNaive, parseValidated, type ParseResult } from './parse.ts';
import { buildPrompt } from './prompt.ts';

/**
 * The versions, one intervention per row.
 *
 * A bundled row attributes nothing, so each version below differs from the one
 * before it in exactly one respect, and the comment on each says which.
 *
 * The inference knobs — thinking level, media resolution, seed, sampling
 * parameters, output ceiling — are frozen in the provider profile from v0
 * onward, not introduced at v2. Freezing them later would have made v2 a
 * bundle of "locale handling plus whatever the knobs did", and the knobs are a
 * legitimate intervention on their own. The cost of freezing them early is
 * that v0 is slightly less naive than a true quickstart in that one respect;
 * the benefit is that every row after it is attributable.
 */

export interface ExtractorVersion {
  id: string;
  label: string;
  /** Models this version may call, in the order it tries them. */
  models: readonly ModelId[];
  normaliser: Normaliser;
  prompt: string;
  promptHash: string;
  /** Sanitised wire schema, or null for the version that sends none. */
  schema: Record<string, unknown> | null;
  schemaHash: string | null;
  parse: (text: string) => ParseResult;
  /**
   * Whether this version escalates to a stronger model when the model-free
   * verification checks fail.
   */
  routes: boolean;
  /** One line, for the table footnote. */
  intervention: string;
}

const wire = buildWireSchema();

const NAIVE_PROMPT = buildPrompt({ structured: false });
const STRUCTURED_PROMPT = buildPrompt({ structured: true });

/**
 * v0 — the idiomatic naive version.
 *
 * A plain-text prompt, JSON asked for in prose, `JSON.parse` on the result, no
 * schema, no retry on a bad parse, no normalisation beyond trimming. This is
 * the shape of a quickstart, and the row that earns the credit: anyone can
 * ship the optimised version and call it good.
 *
 * It is not a straw man. The field descriptions are identical to every later
 * version's, it asks for bounding boxes like the others so the localisation
 * column is comparable, and the parser strips a code fence because that is the
 * first thing a real developer adds after their second manual test.
 */
export const V0_NAIVE: ExtractorVersion = {
  id: 'v0',
  label: 'v0 — idiomatic naive prompt',
  models: [STRONG_MODEL],
  normaliser: NAIVE_NORMALISER,
  prompt: NAIVE_PROMPT,
  promptHash: hashValue({ prompt: NAIVE_PROMPT, structured: false }),
  schema: null,
  schemaHash: null,
  parse: parseNaive,
  routes: false,
  intervention: 'baseline: prose prompt, no schema, no validation, no locale handling',
};

/**
 * v1 — constrained decoding.
 *
 * The single change from v0 is that the request carries a sanitised JSON
 * schema and the response is validated against the full Zod schema. Same
 * model, same thinking level, same field descriptions, same normaliser.
 *
 * What this is expected to do is narrow: structural violation becomes
 * impossible, so parse-failure rate goes to approximately zero *by
 * construction* and stops being a useful metric after this row. What it does
 * not touch is semantic validity — a structurally perfect object full of
 * wrong values scores exactly as badly as before.
 */
export const V1_CONSTRAINED: ExtractorVersion = {
  id: 'v1',
  label: 'v1 — constrained decoding',
  models: [STRONG_MODEL],
  normaliser: NAIVE_NORMALISER,
  prompt: STRUCTURED_PROMPT,
  promptHash: hashValue({ prompt: STRUCTURED_PROMPT, structured: true }),
  schema: wire.schema,
  schemaHash: hashValue(wire.schema),
  parse: parseValidated,
  routes: false,
  intervention: 'adds a sanitised response schema and local validation',
};

/**
 * v2 — locale correctness.
 *
 * The single change from v1 is the normaliser: Unicode presentation forms,
 * bidi controls, tatweel, letter folding, Arabic-Indic digits, Arabic decimal
 * and thousands separators, Hijri and Arabic-month date parsing, and a
 * bilingual currency lexicon.
 *
 * Nothing about the request changes — same prompt, same schema, same model,
 * same knobs. So the whole of this row's delta is our own post-processing, and
 * the Arabic slice is where it should show up.
 */
export const V2_LOCALE: ExtractorVersion = {
  id: 'v2',
  label: 'v2 — Arabic normalisation',
  models: [STRONG_MODEL],
  normaliser: LOCALE_NORMALISER,
  prompt: STRUCTURED_PROMPT,
  promptHash: hashValue({ prompt: STRUCTURED_PROMPT, structured: true }),
  schema: wire.schema,
  schemaHash: hashValue(wire.schema),
  parse: parseValidated,
  routes: false,
  intervention: 'adds the locale normalisation chain, Hijri dates and the currency lexicon',
};

/**
 * v3 — cheap-model-first routing.
 *
 * The single change from v2 is which model runs first. The cheap model
 * answers; the model-free verification checks run on its answer; if any fails,
 * the strong model is asked and its answer is used instead.
 *
 * The thinking level is pinned to the one level both models accept, so
 * escalating changes the model and nothing else. Letting each model run at its
 * own default would change model *and* thinking floor in one step — the
 * bundled-intervention problem recurring inside the routing design.
 */
export const V3_ROUTED: ExtractorVersion = {
  id: 'v3',
  label: 'v3 — cheap-model-first routing',
  models: [CHEAP_MODEL, STRONG_MODEL],
  normaliser: LOCALE_NORMALISER,
  prompt: STRUCTURED_PROMPT,
  promptHash: hashValue({ prompt: STRUCTURED_PROMPT, structured: true }),
  schema: wire.schema,
  schemaHash: hashValue(wire.schema),
  parse: parseValidated,
  routes: true,
  intervention: 'tries the cheap model first, escalating on a failed verification check',
};

export const VERSIONS: readonly ExtractorVersion[] = [
  V0_NAIVE,
  V1_CONSTRAINED,
  V2_LOCALE,
  V3_ROUTED,
];

export function versionById(id: string): ExtractorVersion {
  const found = VERSIONS.find((v) => v.id === id);
  if (found === undefined) {
    throw new RangeError(`unknown version ${id}; known: ${VERSIONS.map((v) => v.id).join(', ')}`);
  }
  return found;
}

export { buildPrompt, parseNaive, parseValidated };
export type { ParseResult };
