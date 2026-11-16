import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { PROVIDER_PROFILE, type ModelId } from '@qiyas/schema';
import { DERIVED_DIR, loadManifest, loadRecord } from '../generator/corpus.ts';
import type { CorpusManifest, DocumentEntry } from '../generator/manifest.ts';
import { env } from '../env.ts';
import { ProviderClient } from '../provider/client.ts';
import type { CallRecord, RunProvenance } from '../run-record.ts';
import { SpendCeilingExceededError, SpendGuard } from '../spend-guard.ts';
import type { ExtractorVersion } from '../versions/index.ts';
import { extractDocument, type ExtractionAttempt } from './extract.ts';

/**
 * The sweep.
 *
 * Two things here are not incidental:
 *
 * **Concurrency is recorded, not just configured.** A latency figure without
 * its concurrency level is meaningless — a serial run measures the model, a
 * concurrent run measures the model plus our own queueing and backoff. Both
 * series are kept and the evidence file says which the table publishes.
 *
 * **The spend guard runs between documents, not only at the end.** A loop bug
 * that re-sends the same document cannot drain the account, because the run
 * stops the moment the accumulated cost — computed from the same recorded
 * tokens the cost column uses — crosses the ceiling.
 */

export interface DocumentResult {
  entry: DocumentEntry;
  /** One attempt per repeat. */
  attempts: ExtractionAttempt[];
}

export interface RunOptions {
  version: ExtractorVersion;
  /** Documents to run. Defaults to the whole corpus. */
  documentIds?: readonly string[];
  /**
   * Stop after this many documents. For a smoke run only — a published row is
   * always the full corpus, and the provenance header records `n` so a
   * truncated run cannot be mistaken for one.
   */
  limit?: number;
  repeats?: number;
  concurrency?: number;
  onProgress?: (done: number, total: number) => void;
  client?: ProviderClient;
}

export interface RunOutcome {
  manifest: CorpusManifest;
  results: DocumentResult[];
  provenance: RunProvenance;
  calls: CallRecord[];
  wallClockMs: number;
  spentUsd: number;
  abortedBySpendGuard: boolean;
}

/** Where the derived, degraded image for a document lives. */
export function derivedImagePath(entry: DocumentEntry): string {
  const extension = entry.degradedFormat === 'jpeg' ? 'jpg' : 'png';
  return path.join(DERIVED_DIR, `${entry.id}.${extension}`);
}

function mimeTypeFor(entry: DocumentEntry): string {
  return entry.degradedFormat === 'jpeg' ? 'image/jpeg' : 'image/png';
}

export async function runEval(options: RunOptions): Promise<RunOutcome> {
  const settings = env();
  const manifest = await loadManifest();
  const repeats = options.repeats ?? 1;
  const concurrency = options.concurrency ?? settings.QIYAS_CONCURRENCY;
  const client = options.client ?? new ProviderClient();
  const guard = new SpendGuard(settings.QIYAS_SPEND_CEILING_USD);

  const chosen =
    options.documentIds === undefined
      ? manifest.documents
      : manifest.documents.filter((d) => options.documentIds?.includes(d.id) === true);
  const selected = options.limit === undefined ? chosen : chosen.slice(0, options.limit);

  const startedAt = new Date();
  const started = performance.now();
  const results: DocumentResult[] = [];
  const calls: CallRecord[] = [];
  let abortedBySpendGuard = false;
  let done = 0;

  // A fixed pool rather than Promise.all over everything: unbounded
  // concurrency on a 200-document sweep is the fastest way to turn a run into
  // a sequence of rate-limit retries, and the recorded latency would then be
  // mostly our own backoff.
  const queue = selected.flatMap((entry) =>
    Array.from({ length: repeats }, (_, r) => ({ entry, repeat: r + 1 })),
  );
  const byDocument = new Map<string, ExtractionAttempt[]>();
  let cursor = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      if (abortedBySpendGuard) return;
      const index = cursor;
      cursor += 1;
      const item = queue[index];
      if (item === undefined) return;

      const image = await readFile(derivedImagePath(item.entry));
      const attempt = await extractDocument({
        documentId: item.entry.id,
        repeat: item.repeat,
        image: { data: image, mimeType: mimeTypeFor(item.entry) },
        version: options.version,
        client,
      });

      for (const call of attempt.calls) {
        calls.push(call);
        try {
          guard.add({
            inputUsd: 0,
            cachedInputUsd: 0,
            outputUsd: 0,
            totalUsd: call.costUsd,
            priceEffectiveFrom: PROVIDER_PROFILE.observedAt,
          });
        } catch (error) {
          if (error instanceof SpendCeilingExceededError) {
            abortedBySpendGuard = true;
            // The partial run still writes a complete record, with the abort
            // recorded in the provenance header. A truncated run that looks
            // like a complete one is worse than no run.
            return;
          }
          throw error;
        }
      }

      const list = byDocument.get(item.entry.id) ?? [];
      list.push(attempt);
      byDocument.set(item.entry.id, list);

      done += 1;
      options.onProgress?.(done, queue.length);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()));

  for (const entry of selected) {
    const attempts = byDocument.get(entry.id);
    if (attempts !== undefined && attempts.length > 0) results.push({ entry, attempts });
  }

  const wallClockMs = performance.now() - started;
  const models: ModelId[] = [...options.version.models];

  return {
    manifest,
    results,
    calls,
    wallClockMs,
    spentUsd: guard.snapshot().spentUsd,
    abortedBySpendGuard,
    provenance: {
      version: options.version.id,
      startedAt: startedAt.toISOString(),
      profileHash: '',
      corpusHash: manifest.corpusHash,
      promptHash: options.version.promptHash,
      schemaHash: options.version.schemaHash,
      n: results.length,
      repeats,
      concurrency,
      priceAsOf: PROVIDER_PROFILE.observedAt,
      priceEffectiveFrom: PROVIDER_PROFILE.observedAt,
      models,
      thinkingLevel: PROVIDER_PROFILE.thinkingLevel,
      mediaResolution: PROVIDER_PROFILE.mediaResolution,
      seed: PROVIDER_PROFILE.seed,
      spendCeilingUsd: settings.QIYAS_SPEND_CEILING_USD,
      ...(abortedBySpendGuard ? { abortedBySpendGuard: true } : {}),
      nodeVersion: process.versions.node,
      sdkVersion: PROVIDER_PROFILE.sdkVersion,
      icuVersion: process.versions.icu ?? 'unknown',
    },
  };
}

/** Load the ground-truth record for a result, for scoring. */
export async function loadTruth(entry: DocumentEntry) {
  return loadRecord(entry.id);
}
