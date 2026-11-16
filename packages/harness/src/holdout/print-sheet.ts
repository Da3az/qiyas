import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJson } from '@qiyas/schema';
import { IMAGES_DIR, loadManifest } from '../generator/corpus.ts';
import { launchBrowser } from '../generator/render.ts';
import { HOLDOUT_DIR } from '../paths.ts';
import { HOLDOUT_MANIFEST, PHOTOS_DIR, type HoldoutManifest } from './loader.ts';
import { selectHoldout } from './select.ts';

/**
 * Build the print-ready sheet for the holdout set.
 *
 * `page.pdf()` here, not `page.screenshot()` — the opposite of the corpus
 * renderer, and for the opposite reason. The corpus needs an *image*, and
 * Playwright has no PDF rasteriser. This needs a *printable document*, and
 * HTML-to-PDF is exactly what `page.pdf()` produces. Because it is a print
 * path, this stylesheet is the one place in the repository where `@media
 * print` rules are meaningful.
 *
 * One document per page, with its id printed small in the corner so a
 * photograph can be named without guesswork.
 */

export interface PrintSheetResult {
  pdfPath: string;
  manifestPath: string;
  documentIds: string[];
}

export async function buildPrintSheet(): Promise<PrintSheetResult> {
  const manifest = await loadManifest();
  const selected = selectHoldout(manifest.documents);

  const pages: string[] = [];
  for (const entry of selected) {
    const png = await readFile(path.join(IMAGES_DIR, `${entry.id}.png`));
    const dataUri = `data:image/png;base64,${png.toString('base64')}`;
    pages.push(`
<section class="sheet">
  <img src="${dataUri}" alt="">
  <p class="slug">${entry.id} &middot; ${entry.language} &middot; ${entry.difficulty}</p>
</section>`);
  }

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Qiyas holdout print sheet</title>
<style>
  @page { size: A4; margin: 12mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; }
  body { font-family: 'Noto Sans', sans-serif; }
  .sheet {
    display: flex; flex-direction: column; align-items: center; justify-content: flex-start;
    height: 273mm; page-break-after: always; break-after: page;
  }
  .sheet:last-child { page-break-after: auto; break-after: auto; }
  .sheet img { max-width: 100%; max-height: 255mm; object-fit: contain; }
  .slug { font-size: 9pt; color: #555; margin-top: 4mm; letter-spacing: 0.4px; }
  @media print { .slug { color: #777; } }
</style>
</head>
<body>
${pages.join('\n')}
</body>
</html>`;

  await mkdir(HOLDOUT_DIR, { recursive: true });
  await mkdir(PHOTOS_DIR, { recursive: true });

  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    const pdfPath = path.join(HOLDOUT_DIR, 'print-sheet.pdf');
    await page.pdf({ path: pdfPath, format: 'A4', printBackground: true });

    const holdoutManifest: HoldoutManifest = {
      // Recorded so a regenerated corpus invalidates the holdout loudly. The
      // photographs depict specific pixels; a different corpus means they
      // depict documents that no longer exist.
      corpusHash: manifest.corpusHash,
      documentIds: selected.map((d) => d.id),
      createdAt: new Date().toISOString(),
    };
    await writeFile(HOLDOUT_MANIFEST, `${canonicalJson(holdoutManifest)}\n`, 'utf8');

    return { pdfPath, manifestPath: HOLDOUT_MANIFEST, documentIds: holdoutManifest.documentIds };
  } finally {
    await browser.close();
  }
}
