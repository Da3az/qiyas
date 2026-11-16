import { BOXABLE_FIELDS, BOX_COORD_MAX, EXTRACTION_FIELD_ORDER } from '@qiyas/schema';

/**
 * The prompt, shared across versions.
 *
 * The field descriptions are **identical in every version**. Only the
 * instruction about output format changes, because that is what constrained
 * decoding replaces. If the descriptions differed too, part of the measured
 * gain from v1 would be a better-worded prompt rather than the schema, and the
 * row would attribute nothing.
 */

/**
 * Stated explicitly rather than relying on a default.
 *
 * The provider documents that detection coordinates are normalised to 0-1000.
 * It does not document the axis order anywhere — that is only implied by its
 * cookbook examples. Saying it in the prompt costs a line and removes a
 * dependency on an undocumented convention; the scorer additionally checks the
 * transposed reading in case this instruction is not followed.
 */
const BOX_INSTRUCTION =
  `For each field also give a bounding box as [ymin, xmin, ymax, xmax], ` +
  `with every coordinate an integer from 0 to ${BOX_COORD_MAX} relative to the page image, ` +
  `where ymin is the top edge and xmin is the left edge. Use null where the field is not on the page.`;

const FIELD_DESCRIPTIONS = `
- reference: the transaction reference or transaction number, exactly as printed
- valueDate: the value date exactly as printed, in whatever calendar and format the document uses
- currency: the currency as printed, whether an ISO code or a written name
- senderName: the name of the sending party, as printed
- senderAccount: the sending account number, as printed, or null if not shown
- beneficiaryName: the name of the receiving party, as printed
- beneficiaryAccount: the receiving account number, as printed, or null if not shown
- beneficiaryIban: the beneficiary IBAN, as printed, including any grouping spaces
- narration: the narration, purpose or remarks text, verbatim and in its original language, or null if not shown
- amount: the transfer amount as printed, with its digits and separators unchanged
- fees: one entry per fee line printed on the document, each with the label exactly as printed and the amount as printed. Use an empty list if none are shown
- totalFees: the total fees figure as printed, or null if the document does not state one
- totalDebited: the total amount debited as printed
`.trim();

/**
 * The instruction every version shares.
 *
 * "Exactly as printed" is load-bearing and appears throughout. Asking for a
 * normalised value would move the digit conversion, separator interpretation
 * and calendar conversion inside the model's own decoding, where it cannot be
 * versioned, measured, or attributed to a row of the table.
 *
 * "Do not guess" is also deliberate. A schema that demands a value is an
 * active incentive to invent one — a published benchmark found one model
 * fabricating a plausible identifier rather than returning empty when the
 * field was visually absent. Making abstention explicitly allowed is the
 * cheapest available defence, and the omission column measures whether it
 * worked.
 */
const CORE = `
You are reading a bank transfer receipt. Extract the following fields from the page image.

${FIELD_DESCRIPTIONS}

Copy every value exactly as it appears on the page. Do not convert digits, do not change
separators, do not reformat dates, and do not translate. If a field is not visible on the
page, return null for it rather than guessing a value.

${BOX_INSTRUCTION}
`.trim();

/**
 * v0's output instruction: JSON asked for in prose, which is what a quickstart
 * does.
 */
const PROSE_JSON_INSTRUCTION = `
Return your answer as a single JSON object with exactly these keys:
${EXTRACTION_FIELD_ORDER.filter((k) => k !== 'boxes').join(', ')}, and boxes.
"fees" is a list of objects with "label" and "amount". "boxes" is an object whose keys are
${BOXABLE_FIELDS.join(', ')} and whose values are the bounding boxes described above.
Return only the JSON object and nothing else.
`.trim();

/**
 * v1 onward: the schema carries the structure, so the prompt does not repeat
 * it.
 *
 * Repeating the key list here would be harmless but dishonest about what the
 * schema is doing — and the provider's own guidance warns that a prompt
 * describing a different property ordering from the schema can produce
 * malformed output.
 */
const SCHEMA_JSON_INSTRUCTION = 'Return the result as JSON.';

export function buildPrompt(options: { structured: boolean }): string {
  return `${CORE}\n\n${options.structured ? SCHEMA_JSON_INSTRUCTION : PROSE_JSON_INSTRUCTION}`;
}
