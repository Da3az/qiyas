import type { Browser, Page } from 'playwright';
import { chromium } from 'playwright';
import { BOX_COORD_MAX, type BoundingBox, type BoxableField, type FeeLabel } from '@qiyas/schema';
import type { TemplateId } from './corpus-spec.ts';
import type { DocumentSpec, PrintedReceipt } from './record.ts';
import { renderTemplate, TEMPLATE_FONTS, TEMPLATE_WIDTHS } from './templates.ts';

/**
 * HTML to PNG, with bounding-box ground truth and a glyph-coverage assertion.
 *
 * **Capture is `page.screenshot({ fullPage: true })`, not `page.pdf()`.**
 * Playwright has no PDF rasteriser — `page.pdf()` is HTML-to-PDF and produces
 * a vector document, not an image. A screenshot also resolves `screen` media
 * queries rather than `print`, which is why the templates are authored for
 * screen.
 *
 * **Arabic fonts are a hard prerequisite whose absence fails silently.** With
 * no Arabic face installed, the browser draws missing-glyph boxes with no error
 * and no warning: the run would produce a hundred valid PNG files, a clean eval
 * pass, and a near-zero Arabic accuracy column that would be blamed on the
 * model for days. A non-empty-file check catches none of that, so this module
 * asks the browser, through the devtools protocol, which font actually drew
 * each Arabic element — and fails the build if it was not the intended face.
 * That single assertion is the highest-value test in the generator.
 */

/** Viewport height before `fullPage` extends the capture to the content. */
const VIEWPORT_HEIGHT = 700;

/**
 * Device scale factor 2, so text is rendered at roughly 192 DPI equivalent.
 *
 * Fixed rather than swept here: the render-DPI pilot in Phase 6 varies it
 * deliberately and reports the curve. Leaving it unpinned would make the cost
 * and latency columns unreproducible, because the per-image token budget is a
 * function of the resolution tier.
 */
export const DEVICE_SCALE_FACTOR = 2;

export interface FontReport {
  selector: string;
  /** Families reported by the devtools protocol, most glyphs first. */
  families: readonly { familyName: string; glyphCount: number }[];
  dominantFamily: string | null;
}

export interface RenderResult {
  png: Buffer;
  /** Image dimensions in device pixels. */
  widthPx: number;
  heightPx: number;
  /** Page dimensions in CSS pixels, which is what the boxes normalise against. */
  cssWidth: number;
  cssHeight: number;
  boxes: Partial<Record<BoxableField, BoundingBox>>;
  feeBoxes: Partial<Record<FeeLabel, BoundingBox>>;
  fonts: readonly FontReport[];
}

interface RawRect {
  field: string;
  kind: 'field' | 'fee';
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PageMetrics {
  cssWidth: number;
  cssHeight: number;
  rects: RawRect[];
}

export async function launchBrowser(): Promise<Browser> {
  return chromium.launch({
    args: [
      // Deterministic text rendering. Without these, subpixel positioning and
      // LCD filtering vary with the host, and the committed PNG hashes would
      // not reproduce even on the same Chromium build.
      '--disable-lcd-text',
      '--font-render-hinting=none',
      '--disable-font-subpixel-positioning',
      '--force-color-profile=srgb',
      '--disable-skia-runtime-opts',
    ],
  });
}

/**
 * Normalise a CSS-pixel rectangle to the project's box convention:
 * `[ymin, xmin, ymax, xmax]`, each an integer in 0-1000.
 */
function toBox(rect: RawRect, cssWidth: number, cssHeight: number): BoundingBox {
  const clamp = (v: number) => Math.max(0, Math.min(BOX_COORD_MAX, Math.round(v)));
  return [
    clamp((rect.y / cssHeight) * BOX_COORD_MAX),
    clamp((rect.x / cssWidth) * BOX_COORD_MAX),
    clamp(((rect.y + rect.height) / cssHeight) * BOX_COORD_MAX),
    clamp(((rect.x + rect.width) / cssWidth) * BOX_COORD_MAX),
  ];
}

/**
 * Which elements to interrogate for font coverage, per language.
 *
 * Only elements whose text is Arabic script are asserted against the Arabic
 * face. The IBAN and the reference are Latin even on an Arabic document, so
 * the browser legitimately draws them with whatever face covers Latin — and
 * asserting the Arabic family on them would fail for the wrong reason.
 */
function fontSelectorsFor(spec: DocumentSpec): string[] {
  // `.l` is on every printed field label in all four layouts, including the
  // table cells of the boxed variant. Picking a selector that exists in only
  // some layouts is how this assertion quietly stops testing anything — the
  // first version of this list used `h1`, which the boxed layout does not have.
  const selectors = ['.l', '[data-field="beneficiaryName"]', '[data-field="senderName"]'];
  if (spec.language === 'ar' && spec.digitScript === 'arabic-indic') {
    selectors.push('[data-field="amount"]');
  }
  return selectors;
}

/**
 * Ask the browser which font actually drew an element.
 *
 * `CSS.getPlatformFontsForNode` reports the faces that supplied glyphs, with a
 * count each, which is the only way to tell a substitution from the intended
 * face: the computed `font-family` says what was *asked for*, not what was
 * used. Playwright types the devtools protocol, so these calls need no casts —
 * the shapes below come from the protocol definitions.
 */
async function collectFonts(page: Page, selectors: readonly string[]): Promise<FontReport[]> {
  const client = await page.context().newCDPSession(page);
  try {
    await client.send('DOM.enable');
    await client.send('CSS.enable');
    const doc = await client.send('DOM.getDocument');
    const reports: FontReport[] = [];

    for (const selector of selectors) {
      const found = await client.send('DOM.querySelector', {
        nodeId: doc.root.nodeId,
        selector,
      });
      // A nodeId of 0 means the selector matched nothing, which is a failure:
      // the probe has stopped testing anything.
      if (found.nodeId === 0) {
        reports.push({ selector, families: [], dominantFamily: null });
        continue;
      }
      const result = await client.send('CSS.getPlatformFontsForNode', {
        nodeId: found.nodeId,
      });
      const families = [...result.fonts]
        .map((f) => ({ familyName: f.familyName, glyphCount: f.glyphCount }))
        .sort((a, b) => b.glyphCount - a.glyphCount);
      reports.push({
        selector,
        families,
        dominantFamily: families[0]?.familyName ?? null,
      });
    }
    return reports;
  } finally {
    await client.detach();
  }
}

export class GlyphCoverageError extends Error {
  readonly reports: readonly FontReport[];
  constructor(templateId: TemplateId, intended: string, reports: readonly FontReport[]) {
    const detail = reports
      .map(
        (r) =>
          `  ${r.selector} -> ${r.dominantFamily ?? '(no font reported)'}${
            r.families.length > 1
              ? ` [also ${r.families
                  .slice(1)
                  .map((f) => f.familyName)
                  .join(', ')}]`
              : ''
          }`,
      )
      .join('\n');
    super(
      `template ${templateId} was not drawn with "${intended}".\n${detail}\n\n` +
        'The browser substitutes a font silently, with no error and no warning, so this ' +
        'would otherwise surface as a near-zero Arabic accuracy column blamed on the model. ' +
        'Install the pinned font packages (fontconfig plus Noto Naskh/Sans/Kufi Arabic) and run fc-cache -f.',
    );
    this.name = 'GlyphCoverageError';
    this.reports = reports;
  }
}

/**
 * Assert that the intended face actually drew the text.
 *
 * The check is on the *dominant* family rather than mere presence, because a
 * fallback that supplies a handful of glyphs is a different situation from a
 * fallback that drew the whole string. A selector that matched nothing is also
 * a failure: it means the template changed and this assertion stopped testing
 * anything, which is the quiet way a guard like this dies.
 */
export function assertGlyphCoverage(templateId: TemplateId, reports: readonly FontReport[]): void {
  const intended = TEMPLATE_FONTS[templateId];
  const bad = reports.filter((r) => r.dominantFamily !== intended);
  if (bad.length > 0) throw new GlyphCoverageError(templateId, intended, reports);
}

export async function renderDocument(
  browser: Browser,
  spec: DocumentSpec,
  printed: PrintedReceipt,
): Promise<RenderResult> {
  const html = renderTemplate(spec, printed);
  const width = TEMPLATE_WIDTHS[spec.templateId];

  const context = await browser.newContext({
    viewport: { width, height: VIEWPORT_HEIGHT },
    deviceScaleFactor: DEVICE_SCALE_FACTOR,
    // Pinned so a host locale cannot change rendering. The document's own
    // `lang` and `dir` attributes drive direction, not the browser locale.
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'light',
    reducedMotion: 'reduce',
    forcedColors: 'none',
  });

  try {
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load' });

    // Wait for font loading to settle before capture. Without this the first
    // paint can land before the face is ready and the text is drawn with a
    // fallback — the same failure the glyph assertion exists to catch, but
    // intermittent, which is worse.
    await page.evaluate(() => document.fonts.ready);

    const metrics = await page.evaluate<PageMetrics>(() => {
      const root = document.documentElement;
      const cssWidth = Math.max(root.scrollWidth, root.clientWidth);
      const cssHeight = Math.max(root.scrollHeight, root.clientHeight);
      const rects: RawRect[] = [];
      for (const el of document.querySelectorAll<HTMLElement>('[data-field]')) {
        const r = el.getBoundingClientRect();
        rects.push({
          field: el.dataset['field'] ?? '',
          kind: 'field',
          x: r.x + window.scrollX,
          y: r.y + window.scrollY,
          width: r.width,
          height: r.height,
        });
      }
      for (const el of document.querySelectorAll<HTMLElement>('[data-fee-label]')) {
        const r = el.getBoundingClientRect();
        rects.push({
          field: el.dataset['feeLabel'] ?? '',
          kind: 'fee',
          x: r.x + window.scrollX,
          y: r.y + window.scrollY,
          width: r.width,
          height: r.height,
        });
      }
      return { cssWidth, cssHeight, rects };
    });

    const fonts = await collectFonts(page, fontSelectorsFor(spec));
    assertGlyphCoverage(spec.templateId, fonts);

    const png = await page.screenshot({ fullPage: true, type: 'png', animations: 'disabled' });

    const boxes: Partial<Record<BoxableField, BoundingBox>> = {};
    const feeBoxes: Partial<Record<FeeLabel, BoundingBox>> = {};
    for (const rect of metrics.rects) {
      const box = toBox(rect, metrics.cssWidth, metrics.cssHeight);
      if (rect.kind === 'fee') {
        feeBoxes[rect.field as FeeLabel] = box;
      } else {
        boxes[rect.field as BoxableField] = box;
      }
    }

    return {
      png,
      widthPx: metrics.cssWidth * DEVICE_SCALE_FACTOR,
      heightPx: metrics.cssHeight * DEVICE_SCALE_FACTOR,
      cssWidth: metrics.cssWidth,
      cssHeight: metrics.cssHeight,
      boxes,
      feeBoxes,
      fonts,
    };
  } finally {
    await context.close();
  }
}
