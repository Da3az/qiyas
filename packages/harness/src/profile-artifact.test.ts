import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { canonicalJson, PROVIDER_PROFILE } from '@qiyas/schema';
import { hashValue } from './hash.ts';
import { PROFILE_ARTIFACT } from './paths.ts';

/**
 * The committed artifact and the TypeScript profile cannot disagree.
 *
 * The profile's hash is stamped into every evidence file. If the artifact were
 * allowed to drift from the code, that hash would be computed from something a
 * reviewer has no way to diff against a previous run, and the content-addressing
 * would be decorative.
 */
describe('the committed provider profile artifact', () => {
  it('matches the frozen profile byte for byte', async () => {
    const onDisk = await readFile(PROFILE_ARTIFACT, 'utf8');
    const expected = `${canonicalJson({ profileHash: hashValue(PROVIDER_PROFILE), profile: PROVIDER_PROFILE })}\n`;
    expect(onDisk).toBe(expected);
  });

  it('carries the hash of its own profile', async () => {
    const parsed: unknown = JSON.parse(await readFile(PROFILE_ARTIFACT, 'utf8'));
    const { profileHash, profile } = parsed as { profileHash: string; profile: unknown };
    expect(profileHash).toBe(hashValue(profile));
    expect(profileHash).toHaveLength(64);
  });

  it('is byte-stable, so re-freezing produces no diff', () => {
    const once = canonicalJson(PROVIDER_PROFILE);
    const twice = canonicalJson(PROVIDER_PROFILE);
    expect(once).toBe(twice);
  });
});
