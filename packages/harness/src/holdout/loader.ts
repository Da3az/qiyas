import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { HOLDOUT_DIR } from '../paths.ts';
import { loadManifest } from '../generator/corpus.ts';
import { selectHoldout } from './select.ts';

/**
 * Loading the photographed holdout set.
 *
 * **Ground truth needs no labelling.** The documents were generated from
 * labels, so the truth for a photographed document is the same record the
 * generator used. That is the whole reason Phase 1 generates documents from
 * labels rather than labelling documents: the human work here is printing and
 * photography, not annotation, which is what makes a real-world holdout
 * affordable at all.
 */

export const PHOTOS_DIR = path.join(HOLDOUT_DIR, 'photos');
export const HOLDOUT_MANIFEST = path.join(HOLDOUT_DIR, 'manifest.json');

export const LIGHTING_CONDITIONS = ['daylight', 'tungsten', 'sidelamp'] as const;
export const ANGLES = ['flat', 'tilt15', 'tilt30'] as const;

export type Lighting = (typeof LIGHTING_CONDITIONS)[number];
export type Angle = (typeof ANGLES)[number];

export interface HoldoutPhoto {
  file: string;
  documentId: string;
  lighting: Lighting;
  angle: Angle;
}

export interface HoldoutManifest {
  /** The corpus this holdout was drawn from. A different corpus invalidates it. */
  corpusHash: string;
  documentIds: string[];
  createdAt: string;
}

/**
 * `<documentId>__<lighting>__<angle>.jpg`.
 *
 * A filename convention rather than a side-car file, because the person doing
 * the work is renaming photographs on a phone or a laptop, and a convention
 * they can see is one they will follow.
 */
const FILENAME_RE = /^(doc-\d{4})__([a-z0-9]+)__([a-z0-9]+)\.(?:jpg|jpeg|png)$/i;

export interface LoadIssue {
  file: string;
  problem: string;
}

export interface LoadedHoldout {
  photos: HoldoutPhoto[];
  issues: LoadIssue[];
  /** Photographs per document, which is what the cluster bootstrap groups on. */
  byDocument: Map<string, HoldoutPhoto[]>;
}

export async function loadHoldout(): Promise<LoadedHoldout> {
  const manifest = await loadManifest();
  const expected = new Set(selectHoldout(manifest.documents).map((d) => d.id));

  let files: string[];
  try {
    files = await readdir(PHOTOS_DIR);
  } catch {
    return { photos: [], issues: [], byDocument: new Map() };
  }

  const photos: HoldoutPhoto[] = [];
  const issues: LoadIssue[] = [];

  for (const file of files.sort()) {
    if (file.startsWith('.')) continue;
    const match = FILENAME_RE.exec(file);
    if (match === null) {
      issues.push({
        file,
        problem: 'filename does not match <documentId>__<lighting>__<angle>.jpg',
      });
      continue;
    }
    const [, documentId = '', lighting = '', angle = ''] = match;

    if (!expected.has(documentId)) {
      // Not a typo to be forgiven: a photograph of a document outside the
      // selection means the holdout is no longer the set that was chosen, and
      // choosing which documents to photograph after seeing results is
      // precisely the thing the holdout exists to rule out.
      issues.push({ file, problem: `${documentId} is not in the selected holdout set` });
      continue;
    }
    if (!(LIGHTING_CONDITIONS as readonly string[]).includes(lighting)) {
      issues.push({ file, problem: `unknown lighting "${lighting}"` });
      continue;
    }
    if (!(ANGLES as readonly string[]).includes(angle)) {
      issues.push({ file, problem: `unknown angle "${angle}"` });
      continue;
    }
    photos.push({
      file: path.join(PHOTOS_DIR, file),
      documentId,
      lighting: lighting as Lighting,
      angle: angle as Angle,
    });
  }

  const byDocument = new Map<string, HoldoutPhoto[]>();
  for (const photo of photos) {
    const list = byDocument.get(photo.documentId) ?? [];
    list.push(photo);
    byDocument.set(photo.documentId, list);
  }

  // A document photographed five times is still one document. Clustering on
  // the document rather than the photograph is what keeps the interval honest
  // — the alternative would make the holdout look three times more precise
  // than it is purely because someone took more pictures.
  for (const id of expected) {
    if (!byDocument.has(id)) {
      issues.push({ file: id, problem: 'no photograph for this selected document' });
    }
  }

  return { photos, issues, byDocument };
}

export async function readPhoto(photo: HoldoutPhoto): Promise<Buffer> {
  return readFile(photo.file);
}

export function mimeTypeFor(photo: HoldoutPhoto): string {
  return photo.file.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
}
