import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * Repository paths, resolved from this module's own location.
 *
 * Deliberately not from `process.cwd()`. A corpus hash that depends on where
 * the command was invoked from is not a corpus hash. `src/` and `dist/` sit at
 * the same depth below the package root, so one expression serves both the
 * type-stripped and the compiled execution paths.
 */
const packageRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

export const PACKAGE_ROOT = packageRoot;
export const REPO_ROOT = path.resolve(packageRoot, '..', '..');

export const CORPUS_DIR = path.join(packageRoot, 'corpus');
export const HOLDOUT_DIR = path.join(packageRoot, 'holdout');
export const DOCS_DIR = path.join(REPO_ROOT, 'docs');
export const EVIDENCE_DIR = path.join(DOCS_DIR, 'evidence');
export const PROFILE_ARTIFACT = path.join(EVIDENCE_DIR, 'provider-profile.json');
