import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { canonicalJson } from '@qiyas/schema';
import { loadManifest, loadRecord } from '../generator/corpus.ts';
import { shortHash } from '../hash.ts';
import { EVIDENCE_DIR } from '../paths.ts';
import { ProviderClient } from '../provider/client.ts';
import { runEval } from '../run/runner.ts';
import { versionById } from '../versions/index.ts';
import { agreementReport, intraRaterReport, type AgreementReport } from './../judge/agreement.ts';
import {
  loadAnnotations,
  pairForCeiling,
  pairWithJudge,
  SECOND_PASS_PATH,
  writeWorksheet,
} from '../judge/annotations.ts';
import { JUDGE_PROFILE, runJudge, type JudgeItem } from '../judge/judge.ts';

/**
 * Run the judge over the free-text narration subset, and — when human
 * annotations exist — report its agreement with them.
 *
 * Synthetic documents only. The holdout gets no judge column, because
 * narration is exactly where privacy-sensitive content lives on a real
 * document.
 */

function parseFlag(argv: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

export interface JudgeEvidence {
  judgeProfile: typeof JUDGE_PROFILE;
  extractorVersion: string;
  corpusHash: string;
  /** The free-text subset size. The judge's denominator, reported as its own n. */
  n: number;
  unusableVerdicts: string[];
  judgeCostUsd: number;
  extractionCostUsd: number;
  agreement: AgreementReport | null;
  ceiling: ReturnType<typeof intraRaterReport> | null;
  startedAt: string;
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const versionId = parseFlag(argv, 'version') ?? 'v2';
  const version = versionById(versionId);

  const manifest = await loadManifest();

  // The judge's denominator is the free-text subset only. The purpose-code
  // half is a closed token scored by exact match; sending it here would spend
  // money to re-derive what string equality already gives, and would inflate
  // the judge's apparent reliability with items no judge could get wrong.
  const freeText = manifest.documents.filter((d) => d.narrationMode === 'free_text');
  console.log(
    `judge: ${freeText.length} free-text documents of ${manifest.documents.length} (${pct(freeText.length / manifest.documents.length)} of the corpus)`,
  );

  const outcome = await runEval({
    version,
    documentIds: freeText.map((d) => d.id),
    onProgress: (done, total) => {
      if (done % 10 === 0 || done === total)
        process.stdout.write(`\r  extracting ${done}/${total}   `);
    },
  });
  process.stdout.write('\n');

  const items: JudgeItem[] = [];
  for (const result of outcome.results) {
    const record = await loadRecord(result.entry.id);
    if (record.truth.narration === null) continue;
    items.push({
      itemId: result.entry.id,
      printed: record.truth.narration,
      extracted: result.attempts[0]?.output?.narration ?? null,
      stratum: result.entry.language,
    });
  }

  const client = new ProviderClient();
  const judged = await runJudge(client, items);

  const worksheet = await writeWorksheet(items);
  const annotations = await loadAnnotations();
  const secondPass = await loadAnnotations(SECOND_PASS_PATH);

  const pairs = pairWithJudge(annotations, judged.verdicts);
  const ceilingPairs = pairForCeiling(annotations, secondPass);

  const gapFlag = parseFlag(argv, 'ceiling-gap-days');
  const evidence: JudgeEvidence = {
    judgeProfile: JUDGE_PROFILE,
    extractorVersion: versionId,
    corpusHash: manifest.corpusHash,
    n: items.length,
    unusableVerdicts: judged.unusable,
    judgeCostUsd: judged.totalCostUsd,
    extractionCostUsd: outcome.spentUsd,
    agreement: pairs.length === 0 ? null : agreementReport(pairs),
    ceiling:
      ceilingPairs.length === 0
        ? null
        : intraRaterReport(ceilingPairs, gapFlag === undefined ? null : Number(gapFlag)),
    startedAt: outcome.provenance.startedAt,
  };

  await mkdir(EVIDENCE_DIR, { recursive: true });
  const file = path.join(EVIDENCE_DIR, 'judge.json');
  await writeFile(file, `${canonicalJson(evidence)}\n`, 'utf8');

  console.log(
    `judge version ${JUDGE_PROFILE.version}, prompt ${shortHash(JUDGE_PROFILE.promptHash)}`,
  );
  console.log(`  items judged     ${judged.verdicts.length}`);
  if (judged.unusable.length > 0) {
    console.log(`  unusable answers ${judged.unusable.length} (reported, never folded into fail)`);
  }
  console.log(`  judge cost       $${judged.totalCostUsd.toFixed(4)}`);
  console.log(`  extraction cost  $${outcome.spentUsd.toFixed(4)}`);

  if (evidence.agreement === null) {
    console.log('');
    console.log(`  No human annotations yet. Worksheet written to:\n    ${worksheet}`);
    console.log('  Label the `label` column PASS or FAIL, save it as annotations.csv in the');
    console.log('  same directory, and re-run. See docs/judge.md and claude-plans/BLOCKED.md.');
    console.log(file);
    process.exit(0);
  }

  const a = evidence.agreement;
  const headline = a.recommended === 'gwetAC1' ? a.gwetAC1 : a.cohensKappa;
  console.log('');
  console.log(`  n                ${a.n}`);
  console.log(`  base rate        ${pct(a.baseRate)} of items the human passed`);
  console.log(`  raw agreement    ${pct(a.rawAgreement)}`);
  console.log(
    `  Cohen's kappa    ${a.cohensKappa.point.toFixed(3)} [${a.cohensKappa.lower.toFixed(3)}, ${a.cohensKappa.upper.toFixed(3)}]`,
  );
  console.log(
    `  Gwet's AC1       ${a.gwetAC1.point.toFixed(3)} [${a.gwetAC1.lower.toFixed(3)}, ${a.gwetAC1.upper.toFixed(3)}]`,
  );
  console.log(`  headline         ${a.recommended} — ${a.recommendationReason}`);
  console.log('  by stratum:');
  for (const s of a.byStratum) {
    console.log(
      `    ${s.stratum.padEnd(6)} n=${String(s.n).padStart(3)}  raw ${pct(s.rawAgreement)}  AC1 ${s.gwetAC1.toFixed(3)}`,
    );
  }

  if (evidence.ceiling === null) {
    console.log('');
    console.log('  No intra-rater ceiling yet. Without it there is no way to tell "the judge is');
    console.log('  wrong" from "the task is ambiguous". Re-label a subset after a gap and save');
    console.log(`  it as ${path.basename(SECOND_PASS_PATH)}.`);
  } else {
    const c = evidence.ceiling;
    console.log('');
    console.log(
      `  intra-rater ceiling  AC1 ${c.gwetAC1.point.toFixed(3)} over ${c.n} items${c.gapDays === null ? '' : `, ${c.gapDays} days apart`}`,
    );
    console.log(
      `  the judge is at ${headline.point.toFixed(3)} against a ceiling of ${c.gwetAC1.point.toFixed(3)}: ` +
        (headline.point >= c.gwetAC1.point - 0.05
          ? 'about as well as the task allows.'
          : 'meaningfully below what the task allows, so this is the judge and not the task.'),
    );
  }
  console.log(file);
}
