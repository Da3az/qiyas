import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJson, PROVIDER_PROFILE } from '@qiyas/schema';
import { hashValue, shortHash } from '../hash.ts';
import { PROFILE_ARTIFACT } from '../paths.ts';

/**
 * Serialise the frozen provider profile to a content-addressed artifact.
 *
 * The profile already lives in TypeScript, so this file is not the source of
 * truth — it is the committed, hashable form of it. Having both means a
 * reviewer can see the profile hash change in a diff, and a test asserts the
 * two cannot disagree. Without the artifact, the hash stamped into every
 * evidence file would be computed from code that nobody can diff against a
 * previous run.
 */
export async function freezeProfile(): Promise<{ hash: string; bytes: number }> {
  const profileHash = hashValue(PROVIDER_PROFILE);
  const artifact = {
    profileHash,
    profile: PROVIDER_PROFILE,
  };
  // The outer object is serialised canonically too, so the file itself is
  // byte-stable and a no-op re-run produces no diff.
  const serialised = `${canonicalJson(artifact)}\n`;
  await mkdir(path.dirname(PROFILE_ARTIFACT), { recursive: true });
  await writeFile(PROFILE_ARTIFACT, serialised, 'utf8');
  return { hash: profileHash, bytes: Buffer.byteLength(serialised) };
}

if (import.meta.main) {
  const { hash, bytes } = await freezeProfile();
  console.log(`provider profile frozen: ${shortHash(hash)} (${bytes} bytes)`);
  console.log(PROFILE_ARTIFACT);
}
