import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Resolved from this module's own location, never from `process.cwd()`. The
 * migration folder has to be found the same way whether the service was
 * started from the repository root or from the package directory.
 */
export const PACKAGE_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
