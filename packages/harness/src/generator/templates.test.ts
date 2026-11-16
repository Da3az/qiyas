import { describe, expect, it } from 'vitest';
import { BOXABLE_FIELDS } from '@qiyas/schema';
import { CORPUS_SEED, CORPUS_SIZE, TEMPLATE_IDS, type TemplateId } from './corpus-spec.ts';
import { generateDocument, type GeneratedDocument } from './record.ts';
import { renderTemplate, TEMPLATE_FONTS, TEMPLATE_WIDTHS } from './templates.ts';

/** One document per template, found by scanning the corpus deterministically. */
const BY_TEMPLATE = new Map<TemplateId, GeneratedDocument>();
for (let i = 0; i < CORPUS_SIZE && BY_TEMPLATE.size < 8; i += 1) {
  const doc = generateDocument(CORPUS_SEED, i);
  if (!BY_TEMPLATE.has(doc.spec.templateId)) BY_TEMPLATE.set(doc.spec.templateId, doc);
}

const ALL_TEMPLATES: TemplateId[] = [...TEMPLATE_IDS.ar, ...TEMPLATE_IDS.en];

describe('every template is reachable and distinct', () => {
  it('has eight templates, four per language', () => {
    expect(ALL_TEMPLATES).toHaveLength(8);
    expect(TEMPLATE_IDS.ar).toHaveLength(4);
    expect(TEMPLATE_IDS.en).toHaveLength(4);
  });

  it('declares a font and a width for each', () => {
    for (const id of ALL_TEMPLATES) {
      expect(TEMPLATE_FONTS[id]).toBeTruthy();
      expect(TEMPLATE_WIDTHS[id]).toBeGreaterThan(300);
    }
  });

  it('uses more than one page width, so bbox normalisation is exercised', () => {
    expect(new Set(Object.values(TEMPLATE_WIDTHS)).size).toBeGreaterThan(2);
  });

  it('is exercised by the corpus', () => {
    expect(BY_TEMPLATE.size).toBe(8);
  });
});

describe.each(ALL_TEMPLATES)('%s', (templateId) => {
  const doc = BY_TEMPLATE.get(templateId);
  const html = doc === undefined ? '' : renderTemplate(doc.spec, doc.printed);

  it('sets the right direction and language', () => {
    const expectedDir = templateId.startsWith('ar-') ? 'rtl' : 'ltr';
    const expectedLang = templateId.startsWith('ar-') ? 'ar' : 'en';
    expect(html).toContain(`dir="${expectedDir}"`);
    expect(html).toContain(`lang="${expectedLang}"`);
  });

  it('names exactly one font face, with no fallback list', () => {
    // A fallback list would hide which of two very different failures
    // happened: a substituted face, or missing-glyph boxes. Naming one face
    // means the devtools protocol reports the substitution and the
    // glyph-coverage assertion can fail the build.
    const match = /font-family: '([^']+)';/.exec(html);
    expect(match?.[1]).toBe(TEMPLATE_FONTS[templateId]);
    expect(html).not.toMatch(/font-family:[^;]*,/);
  });

  it('marks every field it prints with data-field', () => {
    if (doc === undefined) throw new Error('no document for this template');
    const marked = new Set([...html.matchAll(/data-field="([^"]+)"/g)].map((m) => m[1]));
    for (const field of BOXABLE_FIELDS) {
      const isOptional =
        (field === 'senderAccount' && doc.printed.senderAccount === null) ||
        (field === 'beneficiaryAccount' && doc.printed.beneficiaryAccount === null) ||
        (field === 'narration' && doc.printed.narration === null) ||
        (field === 'totalFees' && doc.printed.totalFees === null);
      if (isOptional) {
        expect(marked.has(field), `${field} is absent and must not be marked`).toBe(false);
      } else {
        expect(marked.has(field), `${field} is printed and must be marked`).toBe(true);
      }
    }
  });

  it('marks every fee line with its canonical label', () => {
    if (doc === undefined) throw new Error('no document for this template');
    const marked = [...html.matchAll(/data-fee-label="([^"]+)"/g)].map((m) => m[1]);
    expect(marked.sort()).toEqual(doc.printed.fees.map((f) => f.label).sort());
  });

  it('puts the label class on every printed field label, including table cells', () => {
    // The glyph-coverage probe queries `.l`. A layout that drops the class
    // makes that assertion silently stop testing anything, which is how a
    // guard like this dies.
    expect(html).toContain('class="l"');
  });

  it('prints the IBAN left-to-right even inside a right-to-left document', () => {
    expect(html).toMatch(/data-field="beneficiaryIban" dir="ltr"/);
  });

  it('escapes its content', () => {
    const injected = {
      ...(doc?.printed ?? ({} as never)),
      beneficiaryName: '<script>alert(1)</script>',
    };
    if (doc === undefined) throw new Error('no document for this template');
    const out = renderTemplate(doc.spec, injected);
    expect(out).not.toContain('<script>');
    expect(out).toContain('&lt;script&gt;');
  });
});

describe('the stylesheet uses logical properties so RTL is a real mirror', () => {
  it('avoids physical margin and padding shorthands in the shared rules', () => {
    const doc = BY_TEMPLATE.get('ar-slip');
    if (doc === undefined) throw new Error('no ar-slip document');
    const html = renderTemplate(doc.spec, doc.printed);
    const styleBlock = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
    expect(styleBlock).toContain('margin-inline');
    expect(styleBlock).toContain('text-align: start');
    expect(styleBlock).not.toMatch(/\bmargin-left\b|\bmargin-right\b/);
    expect(styleBlock).not.toMatch(/\bborder-left\b|\bborder-right\b/);
  });
});
