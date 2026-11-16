import type { FeeLabel } from '@qiyas/schema';
import { LABELS } from './pools.ts';
import type { DocumentSpec, PrintedReceipt } from './record.ts';
import type { Language, TemplateId } from './corpus-spec.ts';

/**
 * The eight document templates: four Arabic, four English.
 *
 * They differ structurally rather than only in colour — a two-column slip, a
 * single-column statement, a bordered table, and a narrow mobile-app receipt —
 * because a corpus of recolourings of one layout measures template robustness
 * not at all, and template overfitting is one of the two things the holdout
 * set exists to bound.
 *
 * Three things in here are load-bearing rather than presentational:
 *
 * 1. **`data-field` on every value element.** Bounding-box ground truth is
 *    free precisely because the renderer knows where it put everything; these
 *    attributes are how it tells us.
 *
 * 2. **`font-family` names exactly one face, with no fallback list.** If the
 *    intended Arabic face is missing, the browser falls back silently and
 *    renders either a different face or missing-glyph boxes, with no error and
 *    no warning. A fallback list would hide which of those happened. Naming
 *    one face means `CSS.getPlatformFontsForNode` reports the substitution,
 *    and the glyph-coverage assertion can fail the build.
 *
 * 3. **Everything is authored for `screen`, not `print`.** The renderer
 *    captures with `page.screenshot({ fullPage: true })` because Playwright has
 *    no PDF rasteriser — `page.pdf()` produces HTML-to-PDF, not an image. A
 *    screenshot resolves `screen` media queries, so a `@media print` block
 *    would be silently ignored and the captured layout would not be the one
 *    the stylesheet describes.
 */

/** The face each template asks for, asserted against what actually drew it. */
export const TEMPLATE_FONTS: Readonly<Record<TemplateId, string>> = {
  'ar-slip': 'Noto Naskh Arabic',
  'ar-statement': 'Noto Naskh Arabic',
  'ar-boxed': 'Noto Sans Arabic',
  'ar-mobile': 'Noto Kufi Arabic',
  'en-slip': 'Noto Sans',
  'en-statement': 'Noto Sans',
  'en-boxed': 'Liberation Sans',
  'en-mobile': 'DejaVu Sans',
};

/** Page width in CSS pixels. Varied so bbox normalisation is exercised. */
export const TEMPLATE_WIDTHS: Readonly<Record<TemplateId, number>> = {
  'ar-slip': 820,
  'ar-statement': 760,
  'ar-boxed': 900,
  'ar-mobile': 440,
  'en-slip': 820,
  'en-statement': 760,
  'en-boxed': 900,
  'en-mobile': 440,
};

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * A value cell. `data-field` is what the bbox extractor queries.
 *
 * The IBAN and the reference carry `dir="ltr"` inside an Arabic document,
 * which is how a bank actually prints them. That is also the interesting case:
 * a left-to-right run of Latin letters and European digits inside a
 * right-to-left paragraph is exactly where weak bidi directionality produces
 * reversed digit runs.
 */
function value(field: string, text: string, ltr = false): string {
  const dirAttr = ltr ? ' dir="ltr"' : '';
  return `<span class="v" data-field="${field}"${dirAttr}>${escapeHtml(text)}</span>`;
}

function feeAmount(label: FeeLabel, text: string): string {
  return `<span class="v fee" data-fee-label="${label}">${escapeHtml(text)}</span>`;
}

interface Ctx {
  spec: DocumentSpec;
  printed: PrintedReceipt;
  lang: Language;
  t: (typeof LABELS)['ar'] | (typeof LABELS)['en'];
}

// ---------------------------------------------------------------------------
// Shared stylesheet
// ---------------------------------------------------------------------------

/**
 * Right-to-left support uses CSS logical properties throughout — `margin-inline`,
 * `padding-inline-start`, `border-inline-start`, `text-align: start` — so one
 * stylesheet serves both directions and the Arabic layout is a genuine mirror
 * rather than a separate hand-maintained copy that can drift.
 */
function baseCss(font: string, width: number): string {
  return `
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: '${font}';
  font-size: 15px;
  line-height: 1.6;
  color: #14161a;
  background: #ffffff;
  -webkit-font-smoothing: antialiased;
}
.page {
  width: ${width}px;
  margin-inline: auto;
  padding: 28px 32px 22px;
  background: #ffffff;
}
.brand { display: flex; align-items: baseline; gap: 12px; }
.brand .mark {
  inline-size: 34px; block-size: 34px; border-radius: 8px;
  background: #1f4e5f; color: #fff;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 17px; font-weight: 700;
}
.brand .name { font-size: 18px; font-weight: 700; letter-spacing: 0.1px; }
.brand .city { font-size: 12px; color: #6b7280; }
h1 { font-size: 16px; font-weight: 700; margin: 18px 0 4px; }
.sub { font-size: 12px; color: #6b7280; margin: 0 0 16px; }
.row { display: flex; gap: 10px; padding: 5px 0; }
.row .l { color: #4b5563; font-size: 13px; min-inline-size: 150px; }
.row .v, .v { font-weight: 600; }
.v { font-variant-numeric: tabular-nums; }
.amount-big { font-size: 27px; font-weight: 700; letter-spacing: -0.3px; }
.muted { color: #6b7280; font-weight: 400; }
footer { margin-block-start: 20px; font-size: 11px; color: #9099a6; border-block-start: 1px solid #e5e7eb; padding-block-start: 8px; }
table { inline-size: 100%; border-collapse: collapse; }
th, td { text-align: start; padding: 6px 8px; font-size: 13px; }
`;
}

// ---------------------------------------------------------------------------
// Layouts
// ---------------------------------------------------------------------------

function feeRows(ctx: Ctx): string {
  return ctx.printed.fees
    .map(
      (f) =>
        `<div class="row"><span class="l">${escapeHtml(f.printedLabel)}</span>${feeAmount(f.label, f.amount)}</div>`,
    )
    .join('\n');
}

function feeTableRows(ctx: Ctx): string {
  return ctx.printed.fees
    .map(
      (f) =>
        `<tr><td class="l">${escapeHtml(f.printedLabel)}</td><td class="num">${feeAmount(f.label, f.amount)}</td></tr>`,
    )
    .join('\n');
}

function optionalRow(label: string, field: string, text: string | null, ltr = false): string {
  if (text === null) return '';
  return `<div class="row"><span class="l">${escapeHtml(label)}</span>${value(field, text, ltr)}</div>`;
}

function slipLayout(ctx: Ctx): { css: string; body: string } {
  const { printed: p, t, spec } = ctx;
  const name = ctx.lang === 'ar' ? spec.institution.ar : spec.institution.en;
  const city = ctx.lang === 'ar' ? spec.city.ar : spec.city.en;
  const css = `
.grid { display: grid; grid-template-columns: 1.15fr 1fr; gap: 26px; margin-block-start: 6px; }
.panel { border: 1px solid #e5e7eb; border-radius: 10px; padding: 14px 16px; }
.panel h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.7px; color: #1f4e5f; margin: 0 0 8px; }
.headband { border-block-end: 3px solid #1f4e5f; padding-block-end: 12px; }
.row .l { min-inline-size: 118px; }
.totals { margin-block-start: 14px; border-block-start: 1px dashed #cbd5e1; padding-block-start: 10px; }
`;
  const body = `
<div class="headband brand">
  <span class="mark">${escapeHtml(name.slice(0, 1))}</span>
  <span><span class="name">${escapeHtml(name)}</span><br><span class="city">${escapeHtml(city)}</span></span>
</div>
<h1>${escapeHtml(t.title)}</h1>
<p class="sub">${escapeHtml(t.subtitle)}</p>
<div class="grid">
  <div class="panel">
    <h2>${escapeHtml(t.beneficiary)}</h2>
    <div class="row"><span class="l">${escapeHtml(t.beneficiaryName)}</span>${value('beneficiaryName', p.beneficiaryName)}</div>
    ${optionalRow(t.beneficiaryAccount, 'beneficiaryAccount', p.beneficiaryAccount)}
    <div class="row"><span class="l">${escapeHtml(t.beneficiaryIban)}</span>${value('beneficiaryIban', p.beneficiaryIban, true)}</div>
    <h2 style="margin-block-start:14px">${escapeHtml(t.sender)}</h2>
    <div class="row"><span class="l">${escapeHtml(t.senderName)}</span>${value('senderName', p.senderName)}</div>
    ${optionalRow(t.senderAccount, 'senderAccount', p.senderAccount)}
  </div>
  <div class="panel">
    <div class="row"><span class="l">${escapeHtml(t.reference)}</span>${value('reference', p.reference, true)}</div>
    <div class="row"><span class="l">${escapeHtml(t.valueDate)}</span>${value('valueDate', p.valueDate)}</div>
    <div class="row"><span class="l">${escapeHtml(t.currency)}</span>${value('currency', p.currency)}</div>
    <div class="row"><span class="l">${escapeHtml(t.amount)}</span>${value('amount', p.amount)}</div>
    <h2 style="margin-block-start:12px">${escapeHtml(t.fees)}</h2>
    ${feeRows(ctx)}
    <div class="totals">
      ${optionalRow(t.totalFees, 'totalFees', p.totalFees)}
      <div class="row"><span class="l">${escapeHtml(t.totalDebited)}</span>${value('totalDebited', p.totalDebited)}</div>
    </div>
  </div>
</div>
${p.narration === null ? '' : `<div class="row" style="margin-block-start:14px"><span class="l">${escapeHtml(t.narration)}</span>${value('narration', p.narration)}</div>`}
<footer>${escapeHtml(t.footer)}</footer>
`;
  return { css, body };
}

function statementLayout(ctx: Ctx): { css: string; body: string } {
  const { printed: p, t, spec } = ctx;
  const name = ctx.lang === 'ar' ? spec.institution.ar : spec.institution.en;
  const city = ctx.lang === 'ar' ? spec.city.ar : spec.city.en;
  const css = `
.page { padding-block-start: 34px; }
.brand { border-block-end: 1px solid #d1d5db; padding-block-end: 14px; }
.brand .mark { background: #0f172a; border-radius: 3px; }
.section { margin-block-start: 18px; }
.section h2 { font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #6b7280; margin: 0 0 6px; border-block-end: 1px solid #eef1f4; padding-block-end: 4px; }
.row { border-block-end: 1px solid #f4f6f8; padding: 7px 0; }
.row .l { min-inline-size: 190px; }
.hero { display: flex; align-items: baseline; gap: 10px; margin-block-start: 14px; }
`;
  const body = `
<div class="brand">
  <span class="mark">${escapeHtml(name.slice(0, 1))}</span>
  <span><span class="name">${escapeHtml(name)}</span> <span class="city">— ${escapeHtml(city)}</span></span>
</div>
<h1>${escapeHtml(t.subtitle)}</h1>
<div class="hero">
  <span class="amount-big">${value('amount', p.amount)}</span>
  <span class="muted">${value('currency', p.currency)}</span>
</div>
<div class="section">
  <h2>${escapeHtml(t.title)}</h2>
  <div class="row"><span class="l">${escapeHtml(t.reference)}</span>${value('reference', p.reference, true)}</div>
  <div class="row"><span class="l">${escapeHtml(t.valueDate)}</span>${value('valueDate', p.valueDate)}</div>
  ${optionalRow(t.narration, 'narration', p.narration)}
</div>
<div class="section">
  <h2>${escapeHtml(t.sender)}</h2>
  <div class="row"><span class="l">${escapeHtml(t.senderName)}</span>${value('senderName', p.senderName)}</div>
  ${optionalRow(t.senderAccount, 'senderAccount', p.senderAccount)}
</div>
<div class="section">
  <h2>${escapeHtml(t.beneficiary)}</h2>
  <div class="row"><span class="l">${escapeHtml(t.beneficiaryName)}</span>${value('beneficiaryName', p.beneficiaryName)}</div>
  ${optionalRow(t.beneficiaryAccount, 'beneficiaryAccount', p.beneficiaryAccount)}
  <div class="row"><span class="l">${escapeHtml(t.beneficiaryIban)}</span>${value('beneficiaryIban', p.beneficiaryIban, true)}</div>
</div>
<div class="section">
  <h2>${escapeHtml(t.fees)}</h2>
  ${feeRows(ctx)}
  ${optionalRow(t.totalFees, 'totalFees', p.totalFees)}
  <div class="row"><span class="l">${escapeHtml(t.totalDebited)}</span>${value('totalDebited', p.totalDebited)}</div>
</div>
<footer>${escapeHtml(t.footer)}</footer>
`;
  return { css, body };
}

function boxedLayout(ctx: Ctx): { css: string; body: string } {
  const { printed: p, t, spec } = ctx;
  const name = ctx.lang === 'ar' ? spec.institution.ar : spec.institution.en;
  const city = ctx.lang === 'ar' ? spec.city.ar : spec.city.en;
  const css = `
.page { padding: 22px 26px; }
.frame { border: 2px solid #233247; }
.frame > .head { background: #233247; color: #fff; padding: 10px 14px; display: flex; justify-content: space-between; align-items: baseline; }
.frame > .head .name { font-size: 16px; }
.frame > .head .city { color: #c7d2de; }
table tr:nth-child(even) { background: #f6f8fa; }
table td, table th { border-block-end: 1px solid #e3e8ee; }
table td:first-child { color: #4b5563; inline-size: 42%; }
td.num { font-variant-numeric: tabular-nums; }
.feewrap { padding: 0 14px 12px; }
.feewrap h2 { font-size: 12px; letter-spacing: 0.6px; text-transform: uppercase; color: #233247; margin: 12px 0 4px; }
.feewrap table td:first-child { inline-size: 60%; }
`;
  const feeTable = `
<div class="feewrap">
  <h2>${escapeHtml(t.fees)}</h2>
  <table>
    ${feeTableRows(ctx)}
    ${p.totalFees === null ? '' : `<tr><td class="l"><strong>${escapeHtml(t.totalFees)}</strong></td><td class="num">${value('totalFees', p.totalFees)}</td></tr>`}
    <tr><td class="l"><strong>${escapeHtml(t.totalDebited)}</strong></td><td class="num">${value('totalDebited', p.totalDebited)}</td></tr>
  </table>
</div>`;
  const body = `
<div class="frame">
  <div class="head">
    <span class="name">${escapeHtml(name)}</span>
    <span class="city">${escapeHtml(city)}</span>
  </div>
  <table>
    <tr><td class="l">${escapeHtml(t.title)}</td><td class="num">${escapeHtml(t.subtitle)}</td></tr>
    <tr><td class="l">${escapeHtml(t.reference)}</td><td class="num">${value('reference', p.reference, true)}</td></tr>
    <tr><td class="l">${escapeHtml(t.valueDate)}</td><td class="num">${value('valueDate', p.valueDate)}</td></tr>
    <tr><td class="l">${escapeHtml(t.currency)}</td><td class="num">${value('currency', p.currency)}</td></tr>
    <tr><td class="l">${escapeHtml(t.amount)}</td><td class="num">${value('amount', p.amount)}</td></tr>
    <tr><td class="l">${escapeHtml(t.senderName)}</td><td class="num">${value('senderName', p.senderName)}</td></tr>
    ${p.senderAccount === null ? '' : `<tr><td class="l">${escapeHtml(t.senderAccount)}</td><td class="num">${value('senderAccount', p.senderAccount)}</td></tr>`}
    <tr><td class="l">${escapeHtml(t.beneficiaryName)}</td><td class="num">${value('beneficiaryName', p.beneficiaryName)}</td></tr>
    ${p.beneficiaryAccount === null ? '' : `<tr><td class="l">${escapeHtml(t.beneficiaryAccount)}</td><td class="num">${value('beneficiaryAccount', p.beneficiaryAccount)}</td></tr>`}
    <tr><td class="l">${escapeHtml(t.beneficiaryIban)}</td><td class="num">${value('beneficiaryIban', p.beneficiaryIban, true)}</td></tr>
    ${p.narration === null ? '' : `<tr><td class="l">${escapeHtml(t.narration)}</td><td class="num">${value('narration', p.narration)}</td></tr>`}
  </table>
  ${feeTable}
</div>
<footer>${escapeHtml(t.footer)}</footer>
`;
  return { css, body };
}

function mobileLayout(ctx: Ctx): { css: string; body: string } {
  const { printed: p, t, spec } = ctx;
  const name = ctx.lang === 'ar' ? spec.institution.ar : spec.institution.en;
  const css = `
body { background: #eef1f5; font-size: 14px; }
.page { padding: 18px 16px 24px; background: #eef1f5; }
.card { background: #fff; border-radius: 18px; padding: 20px 18px; box-shadow: 0 1px 3px rgba(16,24,40,.12); }
.tick { inline-size: 42px; block-size: 42px; border-radius: 50%; background: #e7f5ee; color: #11794b; display: flex; align-items: center; justify-content: center; font-size: 22px; margin-inline: auto; }
.center { text-align: center; }
.amount-big { font-size: 30px; display: block; margin-block-start: 8px; }
.row { border-block-end: 1px solid #f0f2f5; padding: 9px 0; justify-content: space-between; }
.row .l { min-inline-size: 0; }
.row .v { text-align: end; max-inline-size: 58%; word-break: break-word; }
.feehead { font-size: 11px; letter-spacing: .8px; text-transform: uppercase; color: #98a2b3; margin-block-start: 14px; }
`;
  const body = `
<div class="card">
  <div class="tick">&#10003;</div>
  <div class="center">
    <span class="amount-big">${value('amount', p.amount)}</span>
    <span class="muted">${value('currency', p.currency)}</span>
    <h1 style="margin-block-start:10px">${escapeHtml(t.subtitle)}</h1>
    <p class="sub">${escapeHtml(name)}</p>
  </div>
  <div class="row"><span class="l">${escapeHtml(t.beneficiaryName)}</span>${value('beneficiaryName', p.beneficiaryName)}</div>
  ${optionalRow(t.beneficiaryAccount, 'beneficiaryAccount', p.beneficiaryAccount)}
  <div class="row"><span class="l">${escapeHtml(t.beneficiaryIban)}</span>${value('beneficiaryIban', p.beneficiaryIban, true)}</div>
  <div class="row"><span class="l">${escapeHtml(t.senderName)}</span>${value('senderName', p.senderName)}</div>
  ${optionalRow(t.senderAccount, 'senderAccount', p.senderAccount)}
  <div class="row"><span class="l">${escapeHtml(t.reference)}</span>${value('reference', p.reference, true)}</div>
  <div class="row"><span class="l">${escapeHtml(t.valueDate)}</span>${value('valueDate', p.valueDate)}</div>
  ${optionalRow(t.narration, 'narration', p.narration)}
  <p class="feehead">${escapeHtml(t.fees)}</p>
  ${feeRows(ctx)}
  ${optionalRow(t.totalFees, 'totalFees', p.totalFees)}
  <div class="row"><span class="l">${escapeHtml(t.totalDebited)}</span>${value('totalDebited', p.totalDebited)}</div>
  <footer>${escapeHtml(t.footer)}</footer>
</div>
`;
  return { css, body };
}

const LAYOUTS: Record<string, (ctx: Ctx) => { css: string; body: string }> = {
  slip: slipLayout,
  statement: statementLayout,
  boxed: boxedLayout,
  mobile: mobileLayout,
};

export function renderTemplate(spec: DocumentSpec, printed: PrintedReceipt): string {
  const lang = spec.language;
  const t = LABELS[lang];
  const variant = spec.templateId.split('-')[1] ?? 'slip';
  const layout = LAYOUTS[variant];
  if (layout === undefined) throw new Error(`unknown template variant: ${spec.templateId}`);

  const font = TEMPLATE_FONTS[spec.templateId];
  const width = TEMPLATE_WIDTHS[spec.templateId];
  const { css, body } = layout({ spec, printed, lang, t });
  const dir = lang === 'ar' ? 'rtl' : 'ltr';

  return `<!doctype html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(t.title)} ${escapeHtml(printed.reference)}</title>
<style>${baseCss(font, width)}${css}</style>
</head>
<body>
<div class="page">
${body}
</div>
</body>
</html>`;
}
