import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { EVIDENCE_DIR } from '../paths.ts';
import { formatGateReport, runGate, type PilotVariances } from '../gate/gate.ts';
import type { EvalResult } from '../scoring/eval-result.ts';

/**
 * Compare a candidate run against the stored baseline and decide whether to
 * block.
 *
 * Exits 1 on a regression, 0 otherwise, and writes the pull-request comment to
 * stdout as a markdown table.
 */

function parseFlag(argv: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

async function readEvidence(file: string): Promise<EvalResult> {
  return JSON.parse(await readFile(file, 'utf8')) as EvalResult;
}

async function readPilot(): Promise<PilotVariances | undefined> {
  try {
    const parsed = JSON.parse(await readFile(path.join(EVIDENCE_DIR, 'pilot.json'), 'utf8')) as {
      variances?: PilotVariances;
    };
    return parsed.variances;
  } catch {
    return undefined;
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const baselineId = parseFlag(argv, 'baseline') ?? 'v2';
  const candidateId = parseFlag(argv, 'candidate') ?? 'v3';
  const commentPath = parseFlag(argv, 'comment');

  const baseline = await readEvidence(path.join(EVIDENCE_DIR, `${baselineId}.json`));
  const candidate = await readEvidence(path.join(EVIDENCE_DIR, `${candidateId}.json`));
  const pilot = await readPilot();

  const report = runGate(baseline, candidate, pilot === undefined ? {} : { pilot });
  const comment = [
    `### Eval gate: \`${candidateId}\` against \`${baselineId}\``,
    '',
    formatGateReport(report),
  ].join('\n');

  console.log(comment);
  if (commentPath !== undefined) await writeFile(commentPath, `${comment}\n`, 'utf8');

  if (!report.passed) {
    console.error(
      '\nThe gate blocked. If you believe this is spurious, that is a statistics bug — ' +
        'fix the statistics. Do not loosen the threshold.',
    );
    process.exit(1);
  }
  if (report.advisoryOnly) {
    console.error('\nAdvisory only: no pilot variance estimates, so nothing can block.');
  }
  process.exit(0);
}
