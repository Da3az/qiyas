import process from 'node:process';
import { loadManifest, toolchainDifferences, verifyCorpus } from '../generator/corpus.ts';
import { launchBrowser } from '../generator/render.ts';
import { shortHash } from '../hash.ts';

/**
 * Verify the committed corpus reproduces.
 *
 * Exits non-zero on any discrepancy, so CI fails rather than publishing a
 * number measured against an artifact that has since changed.
 */
if (import.meta.main) {
  const manifest = await loadManifest();
  const issues = await verifyCorpus();

  console.log(
    `corpus ${shortHash(manifest.corpusHash)}  spec ${shortHash(manifest.specHash)}  ${manifest.documents.length} documents`,
  );

  // Reported, never a failure. The committed files are intact either way —
  // hashing them is a separate check. This says whether *regenerating* here
  // would produce the same pixels, and names what moved if not.
  const browser = await launchBrowser();
  let differences;
  try {
    differences = await toolchainDifferences(manifest, browser.version());
  } finally {
    await browser.close();
  }
  if (differences.length === 0) {
    console.log('toolchain matches the one that produced the committed renders');
  } else {
    console.log('toolchain differs from the one that produced the committed renders:');
    for (const d of differences) {
      console.log(`  ${d.field}: committed ${d.committed}, here ${d.current}`);
    }
    console.log(
      '  regenerating here would produce different pixels. Use infra/regenerate-corpus.sh.',
    );
  }

  if (issues.length === 0) {
    console.log('all records, committed renders and derived images reproduce');
    process.exit(0);
  }

  console.error(`\n${issues.length} issue(s):\n`);
  const byKind = new Map<string, number>();
  for (const issue of issues) {
    byKind.set(issue.kind, (byKind.get(issue.kind) ?? 0) + 1);
  }
  for (const [kind, count] of byKind) console.error(`  ${kind}: ${count}`);
  console.error('');
  for (const issue of issues.slice(0, 20)) {
    console.error(`  ${issue.documentId}  ${issue.kind}  ${issue.detail}`);
  }
  if (issues.length > 20) console.error(`  ... and ${issues.length - 20} more`);

  if (byKind.has('derived-hash')) {
    console.error(
      '\nA derived-hash failure means the image library changed its output. The committed ' +
        'renders are intact; what moved is what the model actually sees. Regenerate ' +
        'deliberately and re-run the affected rows rather than relaxing this check.',
    );
  }
  if (byKind.has('spec-hash')) {
    console.error(
      '\nA spec-hash failure means a frozen distribution in corpus-spec.ts changed. That is ' +
        'the one thing that must not happen quietly: it is indistinguishable from tuning ' +
        'difficulty against a result.',
    );
  }
  process.exit(1);
}
