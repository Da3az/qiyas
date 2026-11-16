import * as z from 'zod';
import { EXTRACTION_FIELD_ORDER, extractionOutputSchema } from './receipt.ts';

/**
 * The schema sanitiser.
 *
 * The provider compiles a JSON Schema into a state machine that constrains
 * token generation, and "enforces limits on total states, branching paths, and
 * nesting depth. If your schema exceeds these limits, the API rejects the
 * request with a 400 INVALID_ARGUMENT error." **No numeric limits are
 * published** for any of those three dimensions, there is no dry-run
 * validation endpoint, and on the current model generation the rejection is a
 * bare `Request contains an invalid argument.` naming no field and no path.
 *
 * Two consequences shape this file:
 *
 * 1. **Send the smallest schema that still constrains structure, and validate
 *    the full one locally.** Several keywords cost grammar states while
 *    enforcing nothing: the provider "automatically strips and ignores
 *    [minLength, maxLength, minProperties, maxProperties, uniqueItems,
 *    contains, minContains, maxContains] during request normalization rather
 *    than returning an error". `maxItems` is worse than useless — it is the
 *    single most expensive keyword measured, with a bisection finding 40 arrays
 *    carrying `maxItems` rejected 5/5 and the identical schema without it
 *    accepted 5/5. Stripping them loses nothing, because the response is parsed
 *    through the full Zod schema regardless.
 *
 * 2. **A 200 is not evidence the grammar was applied.** Since unsupported
 *    keywords are silently dropped rather than rejected, the only way to know
 *    constrained decoding actually ran is to put something in the schema that
 *    could not appear by chance. That is the canary field.
 */

/**
 * The keywords the provider documents as supported for `responseJsonSchema`,
 * taken from the SDK's own docstring rather than from a guide page.
 */
export const SUPPORTED_KEYWORDS: ReadonlySet<string> = new Set([
  '$id',
  '$defs',
  '$ref',
  '$anchor',
  'type',
  'format',
  'title',
  'description',
  'enum',
  'items',
  'prefixItems',
  'minItems',
  'maxItems',
  'minimum',
  'maximum',
  'anyOf',
  'oneOf',
  'properties',
  'additionalProperties',
  'required',
  // Non-standard, provider-specific, and the whole point of the emission order.
  'propertyOrdering',
]);

/**
 * Keywords removed on the wire. Two groups, for two different reasons.
 *
 * Ignored anyway — present in a schema the provider normalises away, so
 * leaving them in creates a false impression that they constrain anything:
 * `minLength`, `maxLength`, `minProperties`, `maxProperties`, `uniqueItems`,
 * `contains`, `minContains`, `maxContains`, `pattern`, `format`.
 *
 * Supported but expensive, and locally checkable, so not worth grammar states:
 * `minItems`, `maxItems`, `minimum`, `maximum`.
 *
 * Unsupported and liable to cause a bare 400: `const`, `multipleOf`, `not`,
 * `if`, `then`, `else`, `patternProperties`, `dependentRequired`,
 * `dependentSchemas`, `unevaluatedProperties`, `unevaluatedItems`,
 * `exclusiveMinimum`, `exclusiveMaximum`, `propertyNames`.
 *
 * Meta: `$schema`, `examples`, `default`, `deprecated`, `readOnly`,
 * `writeOnly`, `$comment`.
 */
export const STRIPPED_KEYWORDS: ReadonlySet<string> = new Set([
  'minLength',
  'maxLength',
  'minProperties',
  'maxProperties',
  'uniqueItems',
  'contains',
  'minContains',
  'maxContains',
  'pattern',
  'format',
  'minItems',
  'maxItems',
  'minimum',
  'maximum',
  'const',
  'multipleOf',
  'not',
  'if',
  'then',
  'else',
  'patternProperties',
  'dependentRequired',
  'dependentSchemas',
  'unevaluatedProperties',
  'unevaluatedItems',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'propertyNames',
  '$schema',
  'examples',
  'default',
  'deprecated',
  'readOnly',
  'writeOnly',
  '$comment',
]);

/**
 * The structural budget this project declares for itself.
 *
 * These are not the provider's limits — the provider publishes none. They are a
 * self-imposed ceiling, asserted by a test, chosen well below every
 * community-measured rejection threshold. Reported depth figures do not
 * reconcile (one bisection found 32 accepted / 33 rejected, another hit an
 * explicit depth error at 5-6 levels), which is consistent with two separate
 * ceilings: a request-parse recursion wall around 32 and a much lower grammar
 * depth budget interacting with total state count. Staying under 6 is below
 * both readings.
 */
export const SCHEMA_BUDGET = {
  maxDepth: 6,
  maxProperties: 64,
  maxEnumValues: 32,
  maxSerialisedBytes: 8_192,
} as const;

/**
 * Two tokens the model would not emit unprompted, mentioned nowhere in the
 * prompt. Constrained decoding guarantees one of them appears in the output.
 *
 * Anything else — a different string, or the key absent — means the grammar was
 * not applied to this call, and the run records that rather than publishing
 * accuracy figures from an unconstrained generation. One production system ran
 * five days with constrained decoding silently off before noticing.
 */
export const CANARY_FIELD = '_schemaCanary';
export const CANARY_VALUES = ['QYS-VERIFIED-ALPHA', 'QYS-VERIFIED-BETA'] as const;

export type NullStyle = 'type-array' | 'any-of';

export interface SanitiseOptions {
  /**
   * How to express "this field may be null".
   *
   * `type-array` emits `type: ["string", "null"]`, which is what Zod produces
   * and which `responseJsonSchema` accepts; it is also cheaper in the branching
   * budget than a union. `any-of` rewrites it to
   * `anyOf: [{type:"string"},{type:"null"}]` as a fallback if a preflight
   * rejection ever suggests the type-array form is the problem.
   *
   * Flattening the union to a bare `type: "string"` is not an option: without
   * the null branch the model has been observed emitting the four-character
   * string `"null"` instead of a real null, which the scorer would then count
   * as a value rather than an omission.
   */
  nullStyle?: NullStyle;
  /** Root-level emission order handed to the provider. */
  propertyOrdering?: readonly string[];
  /** Include the constrained-decoding canary. Off for v0, which sends no schema. */
  includeCanary?: boolean;
}

export interface StrippedEntry {
  path: string;
  keyword: string;
}

export interface SanitiseResult {
  schema: Record<string, unknown>;
  stripped: readonly StrippedEntry[];
  /** Every keyword that survived, for the allowlist assertion. */
  keywordsPresent: readonly string[];
  depth: number;
  propertyCount: number;
  enumValueCount: number;
  serialisedBytes: number;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * UTF-8 byte length without `TextEncoder`.
 *
 * This package is shared with the browser bundle, so it declares no ambient
 * globals beyond the language itself — a `TextEncoder` reference would force
 * either `@types/node` or the DOM lib into a package that needs neither.
 */
function utf8ByteLength(s: string): number {
  let bytes = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp < 0x80) bytes += 1;
    else if (cp < 0x800) bytes += 2;
    else if (cp < 0x10000) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}

/**
 * Walk a JSON Schema, removing stripped keywords and recording what was
 * removed and where. Returns a new structure; the input is never mutated.
 */
export function sanitiseForProvider(
  jsonSchema: unknown,
  options: SanitiseOptions = {},
): SanitiseResult {
  const nullStyle: NullStyle = options.nullStyle ?? 'type-array';
  const stripped: StrippedEntry[] = [];
  const keywordsPresent = new Set<string>();
  let depth = 0;
  let propertyCount = 0;
  let enumValueCount = 0;

  function walk(node: unknown, path: string, level: number): unknown {
    if (level > depth) depth = level;
    if (Array.isArray(node)) return node.map((item, i) => walk(item, `${path}[${i}]`, level));
    if (!isPlainObject(node)) return node;

    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (STRIPPED_KEYWORDS.has(key)) {
        stripped.push({ path, keyword: key });
        continue;
      }
      keywordsPresent.add(key);

      if (key === 'properties' && isPlainObject(value)) {
        const props: Record<string, unknown> = {};
        for (const [propName, propSchema] of Object.entries(value)) {
          propertyCount += 1;
          props[propName] = walk(propSchema, `${path}/properties/${propName}`, level + 1);
        }
        out[key] = props;
        continue;
      }

      if (key === 'enum' && Array.isArray(value)) {
        enumValueCount += value.length;
        out[key] = value;
        continue;
      }

      if (key === 'type' && Array.isArray(value) && nullStyle === 'any-of') {
        // Deferred: handled after the loop, so it can replace `type` wholesale.
        out[key] = value;
        continue;
      }

      out[key] = walk(value, `${path}/${key}`, level + 1);
    }

    if (nullStyle === 'any-of' && Array.isArray(out['type'])) {
      const types = out['type'] as string[];
      delete out['type'];
      const rest = { ...out };
      for (const k of Object.keys(rest)) delete out[k];
      out['anyOf'] = types.map((t) => ({ type: t }));
      for (const [k, v] of Object.entries(rest)) {
        if (k === 'description' || k === 'title') out[k] = v;
      }
      keywordsPresent.add('anyOf');
    }

    return out;
  }

  const walked = walk(jsonSchema, '#', 1);
  const schema = isPlainObject(walked) ? walked : {};

  if (options.includeCanary === true && isPlainObject(schema['properties'])) {
    const props = schema['properties'];
    props[CANARY_FIELD] = { type: 'string', enum: [...CANARY_VALUES] };
    propertyCount += 1;
    enumValueCount += CANARY_VALUES.length;
    if (Array.isArray(schema['required'])) {
      schema['required'] = [...(schema['required'] as string[]), CANARY_FIELD];
    }
  }

  if (options.propertyOrdering !== undefined) {
    const ordering =
      options.includeCanary === true
        ? [...options.propertyOrdering, CANARY_FIELD]
        : [...options.propertyOrdering];
    schema['propertyOrdering'] = ordering;
    keywordsPresent.add('propertyOrdering');
  }

  const serialised = JSON.stringify(schema);

  return {
    schema,
    stripped,
    keywordsPresent: [...keywordsPresent].sort(),
    depth,
    propertyCount,
    enumValueCount,
    serialisedBytes: utf8ByteLength(serialised),
  };
}

/** The wire schema v1 onward sends, derived from the one frozen Zod schema. */
export function buildWireSchema(options: SanitiseOptions = {}): SanitiseResult {
  const jsonSchema = z.toJSONSchema(extractionOutputSchema, { target: 'draft-2020-12' });
  return sanitiseForProvider(jsonSchema, {
    nullStyle: 'type-array',
    propertyOrdering: EXTRACTION_FIELD_ORDER,
    includeCanary: true,
    ...options,
  });
}

export interface BudgetViolation {
  dimension: keyof typeof SCHEMA_BUDGET | 'unsupported-keyword';
  detail: string;
}

/**
 * Check a sanitised schema against the self-imposed budget and the allowlist.
 *
 * This runs in the unit test suite with no network access. Finding a schema
 * problem at eval time instead would waste a whole sweep, and the provider's
 * 400 would not say which field caused it.
 */
export function checkSchemaBudget(result: SanitiseResult): BudgetViolation[] {
  const violations: BudgetViolation[] = [];

  for (const keyword of result.keywordsPresent) {
    if (!SUPPORTED_KEYWORDS.has(keyword)) {
      violations.push({
        dimension: 'unsupported-keyword',
        detail: `${keyword} is neither in the provider's supported list nor stripped`,
      });
    }
  }
  if (result.depth > SCHEMA_BUDGET.maxDepth) {
    violations.push({ dimension: 'maxDepth', detail: `depth ${result.depth}` });
  }
  if (result.propertyCount > SCHEMA_BUDGET.maxProperties) {
    violations.push({ dimension: 'maxProperties', detail: `${result.propertyCount} properties` });
  }
  if (result.enumValueCount > SCHEMA_BUDGET.maxEnumValues) {
    violations.push({ dimension: 'maxEnumValues', detail: `${result.enumValueCount} enum values` });
  }
  if (result.serialisedBytes > SCHEMA_BUDGET.maxSerialisedBytes) {
    violations.push({
      dimension: 'maxSerialisedBytes',
      detail: `${result.serialisedBytes} bytes`,
    });
  }
  return violations;
}
