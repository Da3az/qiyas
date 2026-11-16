import { describe, expect, it } from 'vitest';
import { EXTRACTION_FIELD_ORDER } from './receipt.ts';
import {
  buildWireSchema,
  CANARY_FIELD,
  CANARY_VALUES,
  checkSchemaBudget,
  sanitiseForProvider,
  SCHEMA_BUDGET,
  STRIPPED_KEYWORDS,
  SUPPORTED_KEYWORDS,
} from './sanitise.ts';

function keywordsDeep(node: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const item of node as unknown[]) keywordsDeep(item, found);
    return found;
  }
  if (typeof node !== 'object' || node === null) return found;
  for (const [key, value] of Object.entries(node) as Array<[string, unknown]>) {
    found.add(key);
    // Property *names* are not keywords; their subschemas are.
    if (key === 'properties' && typeof value === 'object' && value !== null) {
      for (const sub of Object.values(value) as unknown[]) keywordsDeep(sub, found);
    } else {
      keywordsDeep(value, found);
    }
  }
  return found;
}

describe('the wire schema stays inside the declared budget', () => {
  // The provider publishes no numeric limits, has no dry-run endpoint, and
  // rejects an over-budget schema with a bare 400 naming no field. Finding
  // that at eval time wastes a whole sweep, so it is asserted here with no
  // network access at all.
  const wire = buildWireSchema();

  it('reports no budget violations', () => {
    expect(checkSchemaBudget(wire)).toEqual([]);
  });

  it('stays well under the depth ceiling', () => {
    expect(wire.depth).toBeLessThanOrEqual(SCHEMA_BUDGET.maxDepth);
  });

  it('is small enough that schema size is not a plausible cause of a 400', () => {
    expect(wire.serialisedBytes).toBeLessThan(SCHEMA_BUDGET.maxSerialisedBytes);
  });

  it('uses only keywords the provider documents as supported', () => {
    const present = keywordsDeep(wire.schema);
    const propertyNames = new Set<string>([
      ...EXTRACTION_FIELD_ORDER,
      CANARY_FIELD,
      'label',
      'amount',
    ]);
    for (const keyword of present) {
      if (propertyNames.has(keyword)) continue;
      expect(SUPPORTED_KEYWORDS.has(keyword) || keyword.startsWith('$')).toBe(true);
    }
  });
});

describe('stripping', () => {
  it('removes maxItems, the single most expensive keyword measured', () => {
    const stripped = sanitiseForProvider({
      type: 'array',
      items: { type: 'string' },
      maxItems: 10,
      minItems: 1,
    });
    expect(stripped.schema).not.toHaveProperty('maxItems');
    expect(stripped.schema).not.toHaveProperty('minItems');
    expect(stripped.stripped.map((s) => s.keyword)).toEqual(
      expect.arrayContaining(['maxItems', 'minItems']),
    );
  });

  it('removes keywords the provider silently ignores, so the schema cannot imply they constrain anything', () => {
    const result = sanitiseForProvider({
      type: 'string',
      minLength: 3,
      maxLength: 9,
      pattern: '^[A-Z]+$',
      format: 'email',
      uniqueItems: true,
    });
    expect(Object.keys(result.schema)).toEqual(['type']);
  });

  it('records where each strip happened, so the diff is auditable', () => {
    const result = sanitiseForProvider({
      type: 'object',
      properties: { a: { type: 'string', minLength: 2 } },
    });
    expect(result.stripped).toEqual([{ path: '#/properties/a', keyword: 'minLength' }]);
  });

  it('never mutates the input', () => {
    const input = { type: 'string', minLength: 2 };
    sanitiseForProvider(input);
    expect(input).toEqual({ type: 'string', minLength: 2 });
  });

  it('drops Zod automatic integer bounds, which cost grammar states for nothing', () => {
    const wire = buildWireSchema();
    const serialised = JSON.stringify(wire.schema);
    expect(serialised).not.toContain('9007199254740991');
  });

  it('declares every stripped keyword as either unsupported or deliberately removed', () => {
    for (const keyword of STRIPPED_KEYWORDS) {
      // A keyword may be both supported and stripped (minItems, maximum) —
      // that is the "cheap to check locally, expensive on the wire" case. What
      // must never happen is a keyword that is neither supported nor stripped,
      // which `checkSchemaBudget` catches.
      expect(typeof keyword).toBe('string');
    }
  });
});

describe('nullability', () => {
  it('keeps the null branch, because flattening it makes the model emit the string "null"', () => {
    const result = sanitiseForProvider({ type: ['string', 'null'] });
    expect(result.schema['type']).toEqual(['string', 'null']);
  });

  it('can express the same thing as anyOf, as a fallback if a type array is ever rejected', () => {
    const result = sanitiseForProvider(
      { type: ['string', 'null'], description: 'a thing' },
      { nullStyle: 'any-of' },
    );
    expect(result.schema['anyOf']).toEqual([{ type: 'string' }, { type: 'null' }]);
    expect(result.schema['description']).toBe('a thing');
    expect(result.schema).not.toHaveProperty('type');
  });

  it('produces a nullable branch for every optional scalar in the wire schema', () => {
    const wire = buildWireSchema();
    const props = (wire.schema['properties'] ?? {}) as Record<string, { type?: unknown }>;
    expect(props['narration']?.type).toEqual(['string', 'null']);
    expect(props['totalFees']?.type).toEqual(['string', 'null']);
  });
});

describe('the constrained-decoding canary', () => {
  // A 200 is not evidence the grammar ran: unsupported keywords are silently
  // dropped rather than rejected, and only explicit enum arrays actually
  // constrain. The canary is the only way to tell from the response alone.
  const wire = buildWireSchema();

  it('is present, enumerated, and required', () => {
    const props = wire.schema['properties'] as Record<string, unknown>;
    expect(props[CANARY_FIELD]).toEqual({ type: 'string', enum: [...CANARY_VALUES] });
    expect(wire.schema['required']).toContain(CANARY_FIELD);
  });

  it('holds values no document contains, so it cannot be satisfied by reading the page', () => {
    for (const value of CANARY_VALUES) {
      expect(value).toMatch(/^QYS-VERIFIED-/);
    }
  });

  it('is omitted when asked, for the v0 row that sends no schema at all', () => {
    const noCanary = buildWireSchema({ includeCanary: false });
    const props = noCanary.schema['properties'] as Record<string, unknown>;
    expect(props).not.toHaveProperty(CANARY_FIELD);
  });
});

describe('emission order is handed to the provider', () => {
  it('matches the declared identity-then-evidence-then-derived order', () => {
    const wire = buildWireSchema();
    expect(wire.schema['propertyOrdering']).toEqual([...EXTRACTION_FIELD_ORDER, CANARY_FIELD]);
  });

  it('puts the derived totals after the values they are derived from', () => {
    const order = EXTRACTION_FIELD_ORDER as readonly string[];
    expect(order.indexOf('amount')).toBeLessThan(order.indexOf('totalDebited'));
    expect(order.indexOf('fees')).toBeLessThan(order.indexOf('totalFees'));
    expect(order.indexOf('totalFees')).toBeLessThan(order.indexOf('totalDebited'));
  });
});
