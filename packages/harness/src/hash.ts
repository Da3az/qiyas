import { createHash } from 'node:crypto';
import { canonicalJson } from '@qiyas/schema';

/**
 * Content hashing.
 *
 * Node-only, which is why it lives in the harness rather than in
 * `packages/schema`: the schema package is imported by the browser bundle and
 * declares no `node:` imports.
 *
 * Hashes are truncated to 16 hex characters wherever they appear in a filename
 * or a table. 64 bits is far beyond what is needed to distinguish a handful of
 * prompt variants, and a full 64-character hash in a README table is noise.
 * The full digest is kept in the run record.
 */

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

/** Hash a value through the canonical serialisation, so key order cannot matter. */
export function hashValue(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

export const SHORT_HASH_LENGTH = 16;

export function shortHash(full: string): string {
  return full.slice(0, SHORT_HASH_LENGTH);
}
