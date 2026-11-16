import process from 'node:process';
import { generateCorpus, MANIFEST_PATH } from '../generator/corpus.ts';
import { shortHash } from '../hash.ts';

/**
 * Regenerate the committed corpus.
 *
 * This is not part of an eval run. The corpus is a committed artifact and
 * regenerating it changes the corpus hash, which invalidates every published
 * number measured against the previous one. Run it deliberately, inside the
 * digest-pinned container, and re-run the affected rows afterwards.
 */

function parseLimit(argv: readonly string[]): number | undefined {
  const flag = argv.find((a) => a.startsWith('--limit='));
  if (flag === undefined) return undefined;
  const n = Number.parseInt(flag.slice('--limit='.length), 10);
  if (!Number.isInteger(n) || n <= 0) {
    throw new RangeError(`--limit must be a positive integer, got ${flag}`);
  }
  return n;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const limit = parseLimit(argv);
  const skipSweeps = argv.includes('--skip-sweeps');

  if (limit !== undefined) {
    console.error(
      `WARNING: generating only ${limit} documents. This is a smoke run; the committed corpus is the full set.`,
    );
  }

  const started = Date.now();
  const manifest = await generateCorpus({
    ...(limit === undefined ? {} : { limit }),
    skipSweeps,
    onProgress: (done, total, id) => {
      if (done % 10 === 0 || done === total) {
        process.stdout.write(`\r  ${done}/${total}  ${id}   `);
      }
    },
  });
  process.stdout.write('\n');

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const bytes = manifest.documents.reduce((s, d) => s + d.cleanPngBytes, 0);
  console.log(`corpus generated in ${seconds}s`);
  console.log(`  documents      ${manifest.documents.length}`);
  console.log(`  committed PNGs ${(bytes / 1024 / 1024).toFixed(1)} MiB`);
  console.log(`  spec hash      ${shortHash(manifest.specHash)}`);
  console.log(`  corpus hash    ${shortHash(manifest.corpusHash)}`);
  console.log(`  chromium       ${manifest.toolchain.chromium}`);
  console.log(`  sharp/libvips  ${manifest.toolchain.sharp} / ${manifest.toolchain.libvips}`);
  console.log(`  icu            ${manifest.toolchain.icu}`);
  console.log(
    `  sweeps         ${manifest.sweeps.jpegQuality.length} jpeg, ${manifest.sweeps.rotationDegrees.length} rotation`,
  );
  console.log(MANIFEST_PATH);
}
