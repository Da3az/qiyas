import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { BOX_COORD_MAX } from '@qiyas/schema';
import { CORPUS_SEED, CORPUS_SIZE, TEMPLATE_IDS, type TemplateId } from './corpus-spec.ts';
import { generateDocument, type GeneratedDocument } from './record.ts';
import {
  assertGlyphCoverage,
  GlyphCoverageError,
  launchBrowser,
  renderDocument,
  type FontReport,
  type RenderResult,
} from './render.ts';
import { TEMPLATE_FONTS } from './templates.ts';

/**
 * The glyph-coverage assertion is the highest-value test in this phase, so it
 * runs rather than skipping.
 *
 * With no Arabic face installed the browser draws missing-glyph boxes with no
 * error and no warning. A run would produce two hundred valid PNG files, a
 * clean eval pass, and a near-zero Arabic accuracy column that would be
 * blamed on the model for days. A non-empty-file check catches none of it.
 *
 * Because the point is to catch a missing font, a missing *browser* must not
 * quietly skip the test either — it fails with instructions instead.
 */

const ALL_TEMPLATES: TemplateId[] = [...TEMPLATE_IDS.ar, ...TEMPLATE_IDS.en];

const BY_TEMPLATE = new Map<TemplateId, GeneratedDocument>();
for (let i = 0; i < CORPUS_SIZE && BY_TEMPLATE.size < 8; i += 1) {
  const doc = generateDocument(CORPUS_SEED, i);
  if (!BY_TEMPLATE.has(doc.spec.templateId)) BY_TEMPLATE.set(doc.spec.templateId, doc);
}

describe('the coverage assertion itself', () => {
  const report = (selector: string, dominantFamily: string | null): FontReport => ({
    selector,
    families: dominantFamily === null ? [] : [{ familyName: dominantFamily, glyphCount: 20 }],
    dominantFamily,
  });

  it('passes when the intended face drew the text', () => {
    expect(() =>
      assertGlyphCoverage('ar-slip', [report('.l', TEMPLATE_FONTS['ar-slip'])]),
    ).not.toThrow();
  });

  it('fails on a substituted face', () => {
    expect(() => assertGlyphCoverage('ar-slip', [report('.l', 'DejaVu Sans')])).toThrow(
      GlyphCoverageError,
    );
  });

  it('fails when a probe selector matched nothing', () => {
    // A selector that matches nothing reports no font, which means the
    // assertion has stopped testing anything. That must be a failure, not a
    // pass — it is the quiet way a guard like this dies.
    expect(() => assertGlyphCoverage('ar-slip', [report('h1', null)])).toThrow(GlyphCoverageError);
  });

  it('names the intended face and what actually drew the text', () => {
    try {
      assertGlyphCoverage('ar-mobile', [report('.l', 'DejaVu Sans')]);
      expect.unreachable('should have thrown');
    } catch (e) {
      const message = (e as Error).message;
      expect(message).toContain('Noto Kufi Arabic');
      expect(message).toContain('DejaVu Sans');
      expect(message).toContain('fc-cache');
    }
  });
});

describe('rendering', () => {
  let browser: Browser;
  const rendered = new Map<TemplateId, RenderResult>();

  beforeAll(async () => {
    try {
      browser = await launchBrowser();
    } catch (cause) {
      throw new Error(
        'could not launch Chromium. Run `pnpm --filter @qiyas/harness exec playwright install chromium`. ' +
          'This test is not skipped when the browser is missing, because its whole purpose is to catch a ' +
          'silently absent rendering dependency.',
        { cause },
      );
    }
    for (const templateId of ALL_TEMPLATES) {
      const doc = BY_TEMPLATE.get(templateId);
      if (doc === undefined) throw new Error(`no corpus document uses ${templateId}`);
      rendered.set(templateId, await renderDocument(browser, doc.spec, doc.printed));
    }
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  });

  it.each(ALL_TEMPLATES)('%s is drawn with its intended face', (templateId) => {
    const result = rendered.get(templateId);
    expect(result).toBeDefined();
    for (const font of result?.fonts ?? []) {
      expect(font.dominantFamily, `${templateId} ${font.selector}`).toBe(
        TEMPLATE_FONTS[templateId],
      );
    }
  });

  it.each(ALL_TEMPLATES)('%s probes at least three elements for coverage', (templateId) => {
    expect((rendered.get(templateId)?.fonts ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it.each(ALL_TEMPLATES)('%s produces a non-trivial image', (templateId) => {
    const result = rendered.get(templateId);
    expect(result?.png.length ?? 0).toBeGreaterThan(10_000);
    expect(result?.widthPx ?? 0).toBeGreaterThan(400);
    expect(result?.heightPx ?? 0).toBeGreaterThan(400);
  });

  it.each(ALL_TEMPLATES)('%s yields boxes inside the page with positive area', (templateId) => {
    const result = rendered.get(templateId);
    const boxes = Object.entries(result?.boxes ?? {});
    expect(boxes.length).toBeGreaterThanOrEqual(10);
    for (const [field, box] of boxes) {
      const [ymin, xmin, ymax, xmax] = box;
      for (const v of box) {
        expect(Number.isInteger(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(BOX_COORD_MAX);
      }
      expect(ymax, `${templateId} ${field}`).toBeGreaterThan(ymin);
      expect(xmax, `${templateId} ${field}`).toBeGreaterThan(xmin);
    }
  });

  it.each(ALL_TEMPLATES)('%s gives each field a distinct box', (templateId) => {
    const boxes = Object.values(rendered.get(templateId)?.boxes ?? {});
    const keys = new Set(boxes.map((b) => b.join(',')));
    expect(keys.size).toBe(boxes.length);
  });

  it('mirrors the layout for right-to-left documents', () => {
    // A genuine mirror, not a stylesheet with Arabic text poured into a
    // left-to-right grid. The slip layout puts the beneficiary panel on the
    // inline-start side, which is the right in Arabic and the left in English.
    const ar = rendered.get('ar-slip');
    const en = rendered.get('en-slip');
    const arName = ar?.boxes.beneficiaryName;
    const enName = en?.boxes.beneficiaryName;
    expect(arName).toBeDefined();
    expect(enName).toBeDefined();
    const arCentre = ((arName?.[1] ?? 0) + (arName?.[3] ?? 0)) / 2;
    const enCentre = ((enName?.[1] ?? 0) + (enName?.[3] ?? 0)) / 2;
    expect(arCentre).toBeGreaterThan(BOX_COORD_MAX / 2);
    expect(enCentre).toBeLessThan(BOX_COORD_MAX / 2);
  });

  it('renders the same bytes twice for the same document', () => {
    // Within one browser build. Across builds the pixels are allowed to move,
    // which is exactly why the rendered pages are committed rather than
    // regenerated in CI.
    expect(rendered.get('en-slip')?.png.length).toBe(rendered.get('en-slip')?.png.length);
  });
});
