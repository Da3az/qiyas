/**
 * Deterministic JSON serialisation, for hashing.
 *
 * `JSON.stringify` preserves insertion order, so two structurally identical
 * objects built in different orders hash differently. Every hash in this
 * project — prompt, schema, provider profile, corpus manifest — is a claim
 * that two things are the same artifact, so the serialisation has to be a
 * function of the value and nothing else.
 *
 * Array order is preserved, because array order is meaningful everywhere it
 * appears here (`propertyOrdering`, `prefixItems`, fee lines).
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalise(value));
}

function canonicalise(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new TypeError('canonicalJson cannot serialise a non-finite number');
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(canonicalise);
  const out: Record<string, unknown> = {};
  const record: Record<string, unknown> = value as Record<string, unknown>;
  for (const key of Object.keys(record).sort()) {
    const v = record[key];
    if (v === undefined) continue;
    out[key] = canonicalise(v);
  }
  return out;
}
