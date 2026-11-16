import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * Stamp the font *binaries* that actually drew the corpus.
 *
 * A Dockerfile line pinning `fonts-noto-core=1.2.3` is only as good as the
 * last time someone verified that the package still contains the face, on the
 * distribution in question, under that name. Hashing the file that fontconfig
 * resolves is stronger and portable: it identifies the exact glyph outlines,
 * independently of which package manager delivered them or what the
 * distribution calls it.
 *
 * It is also the right granularity for this project. A font package can bump
 * its version without touching an Arabic face, and a different package can
 * ship the same file — neither should move the corpus hash, and neither does.
 */

export interface FontStamp {
  family: string;
  /** The file fontconfig resolved, or null when fontconfig is unavailable. */
  file: string | null;
  /** sha256 of that file, truncated for readability. */
  sha256: string | null;
  /**
   * True when fontconfig resolved a *different* family than the one asked for.
   * A fallback at stamp time means the renderer will fall back too, which the
   * glyph-coverage assertion will then catch at render time — but catching it
   * here names the missing face before two hundred pages are drawn.
   */
  substituted: boolean;
}

interface FcMatchResult {
  file: string;
  family: string;
}

async function fcMatch(family: string): Promise<FcMatchResult | null> {
  try {
    const { stdout } = await run('fc-match', ['--format', '%{file}\t%{family}', family], {
      timeout: 5_000,
    });
    const [file = '', families = ''] = stdout.split('\t');
    if (file === '') return null;
    return { file, family: families };
  } catch {
    return null;
  }
}

/**
 * Null rather than a throw when the file cannot be read: an unreadable font
 * file is a weaker signal than a substituted family, and the caller already
 * fails on the latter.
 */
async function hashFontFile(file: string): Promise<string | null> {
  try {
    return createHash('sha256')
      .update(await readFile(file))
      .digest('hex')
      .slice(0, 16);
  } catch {
    return null;
  }
}

export async function stampFonts(families: readonly string[]): Promise<FontStamp[]> {
  const stamps: FontStamp[] = [];
  for (const family of families) {
    const matched = await fcMatch(family);
    if (matched === null) {
      stamps.push({ family, file: null, sha256: null, substituted: false });
      continue;
    }
    const sha256 = await hashFontFile(matched.file);
    // fc-match returns a comma-separated family list for the matched file.
    const resolvedFamilies = matched.family.split(',').map((f) => f.trim());
    stamps.push({
      family,
      file: matched.file,
      sha256,
      substituted: !resolvedFamilies.includes(family),
    });
  }
  return stamps;
}

export class MissingFontError extends Error {
  constructor(stamps: readonly FontStamp[]) {
    const missing = stamps.filter((s) => s.substituted || s.file === null);
    super(
      `fontconfig does not resolve ${missing.map((s) => `"${s.family}"`).join(', ')}.\n` +
        missing.map((s) => `  ${s.family} -> ${s.file ?? '(fontconfig unavailable)'}`).join('\n') +
        '\n\nRendering would silently substitute a face, or draw missing-glyph boxes, with no ' +
        'error. Install fontconfig plus the Noto Naskh / Sans / Kufi Arabic, Liberation and ' +
        'DejaVu families, then run `fc-cache -f`.',
    );
    this.name = 'MissingFontError';
  }
}

/**
 * Fail before rendering rather than after.
 *
 * The glyph-coverage assertion catches a substitution at render time, which is
 * already far better than nothing. Checking here names the missing face before
 * the first page is drawn, which is the difference between a one-line error
 * and a confusing failure two hundred documents into a run.
 */
export function assertFontsAvailable(stamps: readonly FontStamp[]): void {
  if (stamps.some((s) => s.substituted || s.file === null)) {
    throw new MissingFontError(stamps);
  }
}
