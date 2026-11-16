import process from 'node:process';
import { loadManifest } from '../generator/corpus.ts';
import { loadHoldout } from '../holdout/loader.ts';
import { buildPrintSheet } from '../holdout/print-sheet.ts';
import { EXPECTED_HALF_WIDTH_POINTS, selectHoldout } from '../holdout/select.ts';

/**
 * `print-sheet` builds the printable PDF and the selection manifest.
 * `verify` checks the photographs that came back.
 *
 * The human work between those two commands is printing and photography. It
 * is **not** labelling: the documents were generated from labels, so the
 * ground truth for a photographed document is the record the generator
 * already has.
 */

const command = process.argv[2] ?? 'verify';

if (import.meta.main) {
  if (command === 'print-sheet') {
    const result = await buildPrintSheet();
    console.log(`print sheet: ${result.pdfPath}`);
    console.log(`manifest:    ${result.manifestPath}`);
    console.log(`${result.documentIds.length} documents selected\n`);
    console.log('Next:');
    console.log('  1. Print it on ordinary office paper. Do not scan it.');
    console.log('  2. Photograph each sheet with a phone camera under three lighting');
    console.log('     conditions (daylight, tungsten, sidelamp) and three angles');
    console.log('     (flat, tilt15, tilt30 — let the page curl at the steepest one).');
    console.log('  3. Name each file <documentId>__<lighting>__<angle>.jpg and put it in');
    console.log('     packages/harness/holdout/photos/');
    console.log('  4. Run `pnpm --filter @qiyas/harness holdout:verify`.');
    process.exit(0);
  }

  if (command !== 'verify') {
    console.error(`unknown command "${command}". Use print-sheet or verify.`);
    process.exit(2);
  }

  const manifest = await loadManifest();
  const selected = selectHoldout(manifest.documents);
  const loaded = await loadHoldout();

  console.log(
    `holdout: ${selected.length} documents selected from corpus ${manifest.corpusHash.slice(0, 16)}`,
  );
  console.log(
    `photographs found: ${loaded.photos.length} across ${loaded.byDocument.size} documents`,
  );

  if (loaded.photos.length === 0) {
    console.error('\nNo photographs yet. See claude-plans/BLOCKED.md and docs/holdout.md.');
    process.exit(1);
  }

  if (loaded.issues.length > 0) {
    console.error(`\n${loaded.issues.length} issue(s):`);
    for (const issue of loaded.issues.slice(0, 30)) {
      console.error(`  ${issue.file}: ${issue.problem}`);
    }
    process.exit(1);
  }

  console.log(
    `\nAt n = ${loaded.byDocument.size}, clustered by document, expect an interval of roughly ` +
      `+/-${EXPECTED_HALF_WIDTH_POINTS} points. The holdout column is published with that interval, ` +
      'never as a bare figure beside a much tighter synthetic number.',
  );
  process.exit(0);
}
