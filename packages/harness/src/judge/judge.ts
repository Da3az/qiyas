import { STRONG_MODEL, type ModelId } from '@qiyas/schema';
import { hashValue } from '../hash.ts';
import type { ProviderClient } from '../provider/client.ts';
import type { TokenCounts } from '@qiyas/schema';

/**
 * The judge.
 *
 * **Scoped to the free-text narration subset of synthetic documents only.**
 * Two boundaries, both deliberate:
 *
 * *Free-text only*, because the purpose-code half of the narration field is a
 * closed token scored by exact match. Sending it to a judge would spend money
 * to re-derive an answer string equality already has, and would inflate the
 * judge's apparent reliability with items no judge could get wrong.
 *
 * *Synthetic only*, and the holdout gets no judge column at all. Narration is
 * exactly where privacy-sensitive content lives on a real document, so a
 * project that routed narration to a second model for scoring would be
 * building the habit it should not have. The synthetic narration is ours and
 * carries nothing.
 *
 * **Changing the judge changes the ruler.** The prompt, the rubric and the
 * model are versioned together and hashed; agreement is recomputed whenever
 * any of them moves, and a result carries the version it was measured under.
 */

export const JUDGE_VERSION = 1;

/**
 * The rubric, stated in full and versioned with the prompt.
 *
 * Deliberately narrow. The judge is not asked whether the extraction is
 * *good*; it is asked whether the extracted narration says the same thing as
 * the printed narration. A broader question would produce a judgement nobody
 * can audit, and would make agreement with a human a measure of how similarly
 * two parties interpret a vague instruction.
 */
export const JUDGE_RUBRIC = `
Answer PASS when the extracted text conveys the same meaning as the printed text:
the same purpose, the same reference numbers, the same qualifiers. Differences in
whitespace, in diacritics, in how a number is written, or in a trailing punctuation
mark are not differences in meaning.

Answer FAIL when the extracted text omits a reference number, omits or changes a
qualifier, names a different purpose, or adds anything the printed text does not say.

If the extracted text is empty and the printed text is not, answer FAIL.
`.trim();

export const JUDGE_PROMPT = `
You are comparing two pieces of text from a bank transfer receipt: the narration as
printed on the document, and the narration as extracted by another system.

${JUDGE_RUBRIC}

Answer with exactly one word: PASS or FAIL. Give no explanation.
`.trim();

export interface JudgeProfile {
  version: number;
  modelId: ModelId;
  promptHash: string;
  rubricHash: string;
}

/**
 * The strong model judges, deliberately.
 *
 * Using the cheap model to judge the strong model's output would make the
 * judge the weaker instrument, and a disagreement would be as likely to be the
 * judge's fault as the extractor's. The cost is counted in the published
 * total rather than treated as overhead.
 */
export const JUDGE_PROFILE: JudgeProfile = {
  version: JUDGE_VERSION,
  modelId: STRONG_MODEL,
  promptHash: hashValue({ prompt: JUDGE_PROMPT, version: JUDGE_VERSION }),
  rubricHash: hashValue({ rubric: JUDGE_RUBRIC, version: JUDGE_VERSION }),
};

export interface JudgeItem {
  itemId: string;
  /** Narration as printed on the document. */
  printed: string;
  /** Narration as the extractor returned it, or null if it returned none. */
  extracted: string | null;
  /** Language, for disaggregation. */
  stratum: string;
}

export interface JudgeVerdict {
  itemId: string;
  label: 'pass' | 'fail';
  /** Null when the judge said something other than PASS or FAIL. */
  raw: string | null;
  tokens: TokenCounts;
  costUsd: number;
}

function buildJudgeText(item: JudgeItem): string {
  return [
    JUDGE_PROMPT,
    '',
    `PRINTED: ${item.printed}`,
    `EXTRACTED: ${item.extracted ?? '(nothing was extracted)'}`,
  ].join('\n');
}

/**
 * Parse the judge's answer.
 *
 * A reply that is neither PASS nor FAIL is **not** silently treated as a fail.
 * It is an unusable judgement and is recorded as one, because folding it into
 * the fail bucket would make the judge look stricter than it is and would hide
 * a prompt that has stopped working.
 */
export function parseVerdict(text: string | null): 'pass' | 'fail' | null {
  if (text === null) return null;
  const upper = text.trim().toUpperCase();
  if (upper.startsWith('PASS')) return 'pass';
  if (upper.startsWith('FAIL')) return 'fail';
  return null;
}

export interface JudgeRunResult {
  verdicts: JudgeVerdict[];
  /** Items the judge answered unusably. Reported, never folded into `fail`. */
  unusable: string[];
  totalCostUsd: number;
}

/**
 * Run the judge over a set of items.
 *
 * The judge sends text only — no page image. It is comparing two strings, and
 * handing it the document would let it answer a different question from the
 * one the human annotator was asked, which would turn any disagreement into an
 * argument about the task rather than about the judge.
 */
export async function runJudge(
  client: ProviderClient,
  items: readonly JudgeItem[],
): Promise<JudgeRunResult> {
  const verdicts: JudgeVerdict[] = [];
  const unusable: string[] = [];
  let totalCostUsd = 0;

  for (const item of items) {
    const response = await client.generate({
      modelId: JUDGE_PROFILE.modelId,
      prompt: buildJudgeText(item),
      schema: null,
      schemaHash: null,
    });
    totalCostUsd += response.costUsd;

    const label = parseVerdict(response.text);
    if (label === null) {
      unusable.push(item.itemId);
      continue;
    }
    verdicts.push({
      itemId: item.itemId,
      label,
      raw: response.text,
      tokens: response.tokens,
      costUsd: response.costUsd,
    });
  }

  return { verdicts, unusable, totalCostUsd };
}
