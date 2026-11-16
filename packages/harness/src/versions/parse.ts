import {
  CANARY_VALUES,
  CANARY_FIELD,
  extractionOutputSchema,
  type ExtractionOutput,
} from '@qiyas/schema';

/**
 * Turning model text into an `ExtractionOutput`, two ways.
 *
 * The difference between them is the whole of v1, so neither is allowed to
 * borrow from the other.
 */

export interface ParseSuccess {
  ok: true;
  output: ExtractionOutput;
  /** Which canary value came back, or null. Only meaningful on a schema run. */
  canary: string | null;
}

export interface ParseFailure {
  ok: false;
  reason: 'not-json' | 'not-an-object' | 'schema-invalid';
  detail: string;
}

export type ParseResult = ParseSuccess | ParseFailure;

/**
 * The naive parse: strip a code fence, `JSON.parse`, read the fields.
 *
 * **The fence strip is here on purpose, and it is the fair choice.** A
 * competent developer writing this in twenty minutes hits a fenced response on
 * their second manual test and adds exactly this line. Leaving it out would
 * manufacture a parse-failure rate that no real quickstart has, and the v0 row
 * is only worth having if it is the version someone would actually ship.
 *
 * What it genuinely does *not* do is validate. Missing keys become null,
 * unexpected shapes pass through, and nothing is coerced — because that is
 * also what a twenty-minute implementation does.
 */
export function parseNaive(text: string): ParseResult {
  const stripped = text
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .trim();

  let value: unknown;
  try {
    value = JSON.parse(stripped);
  } catch (error) {
    return {
      ok: false,
      reason: 'not-json',
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, reason: 'not-an-object', detail: `got ${typeof value}` };
  }

  const record = value as Record<string, unknown>;
  const str = (key: string): string | null => {
    const v = record[key];
    return typeof v === 'string' && v.length > 0 ? v : null;
  };

  const fees: ExtractionOutput['fees'] = [];
  const rawFees = record['fees'];
  if (Array.isArray(rawFees)) {
    for (const line of rawFees as unknown[]) {
      if (typeof line !== 'object' || line === null) continue;
      const entry = line as Record<string, unknown>;
      const label = entry['label'];
      const amount = entry['amount'];
      if (typeof label === 'string' && typeof amount === 'string') fees.push({ label, amount });
      else if (typeof label === 'string' && typeof amount === 'number') {
        fees.push({ label, amount: String(amount) });
      }
    }
  }

  return {
    ok: true,
    canary: null,
    output: {
      reference: str('reference'),
      valueDate: str('valueDate'),
      currency: str('currency'),
      senderName: str('senderName'),
      senderAccount: str('senderAccount'),
      beneficiaryName: str('beneficiaryName'),
      beneficiaryAccount: str('beneficiaryAccount'),
      beneficiaryIban: str('beneficiaryIban'),
      narration: str('narration'),
      amount: str('amount'),
      fees,
      totalFees: str('totalFees'),
      totalDebited: str('totalDebited'),
      boxes: readBoxes(record['boxes']),
    },
  };
}

/**
 * The validated parse: still `JSON.parse`, then the **full** Zod schema.
 *
 * Structured output is a format guarantee, never a semantic one. `required` is
 * advisory, only explicit enum arrays are genuinely constrained, and several
 * keywords are stripped during request normalisation — so a response that
 * arrived under a schema is still validated here, every time.
 */
export function parseValidated(text: string): ParseResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      reason: 'not-json',
      detail: error instanceof Error ? error.message : String(error),
    };
  }

  const canary = readCanary(value);
  const parsed = extractionOutputSchema.safeParse(stripCanary(value));
  if (!parsed.success) {
    return {
      ok: false,
      reason: 'schema-invalid',
      detail: parsed.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; '),
    };
  }
  return { ok: true, output: parsed.data, canary };
}

/**
 * The canary is read before validation and removed before it.
 *
 * It is a diagnostic about the *request*, not part of the extraction, so it
 * must not reach the scorer — and the schema is `strictObject`, so leaving it
 * in would fail validation on every constrained call.
 */
function readCanary(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const got = (value as Record<string, unknown>)[CANARY_FIELD];
  return typeof got === 'string' && (CANARY_VALUES as readonly string[]).includes(got) ? got : null;
}

function stripCanary(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const { [CANARY_FIELD]: _canary, ...rest } = value as Record<string, unknown>;
  return rest;
}

function readBoxes(value: unknown): ExtractionOutput['boxes'] {
  const out: Record<string, [number, number, number, number] | null> = {};
  if (typeof value === 'object' && value !== null) {
    for (const [field, box] of Object.entries(value as Record<string, unknown>)) {
      out[field] = toBox(box);
    }
  }
  return out as ExtractionOutput['boxes'];
}

function toBox(value: unknown): [number, number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const numbers = (value as unknown[]).map((v) => (typeof v === 'number' ? Math.round(v) : null));
  if (numbers.some((n) => n === null)) return null;
  const [a, b, c, d] = numbers as number[];
  return [a ?? 0, b ?? 0, c ?? 0, d ?? 0];
}
