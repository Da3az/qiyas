import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { PACKAGE_ROOT } from '../paths.ts';
import type { Label, RatingPair } from './agreement.ts';
import type { JudgeItem, JudgeVerdict } from './judge.ts';

/**
 * The human annotations the judge is validated against.
 *
 * Deliberately a flat CSV rather than a tool. The person doing this is reading
 * eighty pairs of short strings and typing PASS or FAIL; anything more
 * elaborate is friction between them and the only task that actually needs a
 * human here.
 */

export const JUDGE_DIR = path.join(PACKAGE_ROOT, 'judge');
export const WORKSHEET_PATH = path.join(JUDGE_DIR, 'worksheet.csv');
export const ANNOTATIONS_PATH = path.join(JUDGE_DIR, 'annotations.csv');
/** The second labelling pass, after a gap, for the intra-rater ceiling. */
export const SECOND_PASS_PATH = path.join(JUDGE_DIR, 'annotations-second-pass.csv');

function escapeCsv(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

/**
 * Write the worksheet a human labels.
 *
 * The judge's own verdict is **not** in the file. Showing it would anchor the
 * annotator to it, and agreement measured against an anchored annotator is
 * agreement with the judge's own opinion reflected back.
 */
export async function writeWorksheet(items: readonly JudgeItem[]): Promise<string> {
  await mkdir(JUDGE_DIR, { recursive: true });
  const rows = [
    'itemId,stratum,printed,extracted,label',
    ...items.map((item) =>
      [
        item.itemId,
        item.stratum,
        escapeCsv(item.printed),
        escapeCsv(item.extracted ?? ''),
        '',
      ].join(','),
    ),
  ];
  await writeFile(WORKSHEET_PATH, `${rows.join('\n')}\n`, 'utf8');
  return WORKSHEET_PATH;
}

interface ParsedRow {
  itemId: string;
  stratum: string;
  label: Label | null;
}

/** Minimal CSV reader: enough for a five-column file with quoted text. */
function parseCsv(text: string): ParsedRow[] {
  const lines = text.split('\n').filter((l) => l.trim().length > 0);
  const rows: ParsedRow[] = [];
  for (const line of lines.slice(1)) {
    const fields: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else if (ch === '"') inQuotes = false;
        else current += ch;
      } else if (ch === '"') inQuotes = true;
      else if (ch === ',') {
        fields.push(current);
        current = '';
      } else current += ch;
    }
    fields.push(current);

    const itemId = fields[0]?.trim() ?? '';
    const stratum = fields[1]?.trim() ?? 'all';
    const raw = (fields[4] ?? '').trim().toLowerCase();
    if (itemId === '') continue;
    rows.push({
      itemId,
      stratum,
      label: raw === 'pass' ? 'pass' : raw === 'fail' ? 'fail' : null,
    });
  }
  return rows;
}

export interface LoadedAnnotations {
  labelled: Map<string, { label: Label; stratum: string }>;
  /** Rows present but left blank. Reported, never guessed at. */
  unlabelled: string[];
}

export async function loadAnnotations(file = ANNOTATIONS_PATH): Promise<LoadedAnnotations> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return { labelled: new Map(), unlabelled: [] };
  }
  const labelled = new Map<string, { label: Label; stratum: string }>();
  const unlabelled: string[] = [];
  for (const row of parseCsv(text)) {
    if (row.label === null) unlabelled.push(row.itemId);
    else labelled.set(row.itemId, { label: row.label, stratum: row.stratum });
  }
  return { labelled, unlabelled };
}

/**
 * Pair human labels with judge verdicts.
 *
 * Only items the human actually labelled are paired. An unlabelled item is
 * dropped rather than defaulted, because a default is a label nobody chose and
 * it would move the agreement figure in whichever direction the default
 * happens to point.
 */
export function pairWithJudge(
  annotations: LoadedAnnotations,
  verdicts: readonly JudgeVerdict[],
): RatingPair[] {
  const pairs: RatingPair[] = [];
  for (const verdict of verdicts) {
    const human = annotations.labelled.get(verdict.itemId);
    if (human === undefined) continue;
    pairs.push({
      itemId: verdict.itemId,
      human: human.label,
      judge: verdict.label,
      stratum: human.stratum,
    });
  }
  return pairs;
}

/**
 * Pair the first labelling pass against the second, for the ceiling.
 *
 * The `judge` side of each pair is the annotator's *second* opinion. Reusing
 * the same type keeps the statistics identical, which is the point: the
 * ceiling has to be computed the same way as the thing it is a ceiling on, or
 * it is not comparable.
 */
export function pairForCeiling(first: LoadedAnnotations, second: LoadedAnnotations): RatingPair[] {
  const pairs: RatingPair[] = [];
  for (const [itemId, firstLabel] of first.labelled) {
    const secondLabel = second.labelled.get(itemId);
    if (secondLabel === undefined) continue;
    pairs.push({
      itemId,
      human: firstLabel.label,
      judge: secondLabel.label,
      stratum: firstLabel.stratum,
    });
  }
  return pairs;
}
