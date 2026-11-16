import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { CANARY_FIELD, CANARY_VALUES, formatMinor } from '@qiyas/schema';
import { loadManifest, loadRecord } from '../generator/corpus.ts';
import type { DocumentRecord } from '../generator/manifest.ts';
import { resetEnvCache } from '../env.ts';
import { ProviderClient } from '../provider/client.ts';
import { V0_NAIVE, V2_LOCALE, V3_ROUTED } from '../versions/index.ts';
import { runEval } from './runner.ts';
import { scoreRun } from '../cli/run-eval.ts';

/**
 * The whole pipeline, end to end, against a mocked provider.
 *
 * This is the test that proves the harness works without a credential: corpus
 * image on disk, a real SDK request, a mocked response, parsing, verification,
 * routing, scoring and the evidence shape. Only the model is fake.
 */

const ENDPOINT = 'https://generativelanguage.googleapis.com/*/models/*';
const server = setupServer();
let savedNoNetwork: string | undefined;

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  savedNoNetwork = process.env['QIYAS_NO_NETWORK'];
  delete process.env['QIYAS_NO_NETWORK'];
  process.env['GEMINI_API_KEY'] = 'test-key-not-a-real-credential';
  resetEnvCache();
});

afterEach(() => {
  server.resetHandlers();
});

afterAll(() => {
  server.close();
  if (savedNoNetwork !== undefined) process.env['QIYAS_NO_NETWORK'] = savedNoNetwork;
  delete process.env['GEMINI_API_KEY'];
  resetEnvCache();
});

const manifest = await loadManifest();
const firstId = manifest.documents[0]?.id ?? 'doc-0000';
const record: DocumentRecord = await loadRecord(firstId);

/** A response that reproduces the ground truth exactly. */
function perfectAnswer(withCanary: boolean): Record<string, unknown> {
  const { truth, boxes } = record;
  const money = (minor: number | null) =>
    minor === null ? null : formatMinor(minor, truth.currency);
  return {
    reference: truth.reference,
    valueDate: truth.valueDateIso,
    currency: truth.currency,
    senderName: truth.senderName,
    senderAccount: truth.senderAccount,
    beneficiaryName: truth.beneficiaryName,
    beneficiaryAccount: truth.beneficiaryAccount,
    beneficiaryIban: truth.beneficiaryIban,
    narration: truth.narration,
    amount: money(truth.amountMinor),
    fees: truth.fees.map((f) => ({ label: f.label, amount: money(f.amountMinor) })),
    totalFees: money(truth.totalFeesMinor),
    totalDebited: money(truth.totalDebitedMinor),
    boxes: Object.fromEntries(
      Object.keys(boxes).map((field) => [field, boxes[field as keyof typeof boxes] ?? null]),
    ),
    ...(withCanary ? { [CANARY_FIELD]: CANARY_VALUES[0] } : {}),
  };
}

function respondWith(body: unknown, usage?: Record<string, number>) {
  return HttpResponse.json({
    candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(body) }] } }],
    usageMetadata: usage ?? { promptTokenCount: 1_200, candidatesTokenCount: 300 },
  });
}

const noSleep = () => new ProviderClient({ sleep: async () => {} });

describe('a perfect model scores a perfect run', () => {
  it('reaches full accuracy through the real request and parse path', async () => {
    const answer = perfectAnswer(false);
    server.use(http.post(ENDPOINT, () => respondWith(answer)));

    const outcome = await runEval({
      version: V0_NAIVE,
      documentIds: [firstId],
      client: noSleep(),
      concurrency: 1,
    });
    const result = await scoreRun(outcome, V0_NAIVE.id);

    expect(result.metrics.n).toBe(1);
    expect(result.metrics.fieldAccuracy).toBe(1);
    expect(result.metrics.hallucinationRate).toBe(0);
    expect(result.metrics.omissionRate).toBe(0);
    expect(result.outcomes.byOutcome['ok']).toBe(1);
  });

  it('records the tokens and computes a cost from them', async () => {
    const answer = perfectAnswer(false);
    server.use(
      http.post(ENDPOINT, () =>
        respondWith(answer, {
          promptTokenCount: 2_000,
          candidatesTokenCount: 400,
          thoughtsTokenCount: 600,
        }),
      ),
    );
    const outcome = await runEval({
      version: V2_LOCALE,
      documentIds: [firstId],
      client: noSleep(),
      concurrency: 1,
    });
    const result = await scoreRun(outcome, V2_LOCALE.id);
    expect(result.cost.inputTokens).toBe(2_000);
    expect(result.cost.thinkingTokens).toBe(600);
    expect(result.cost.totalUsd).toBeGreaterThan(0);
    expect(result.cost.perDocumentUsd).toBeCloseTo(result.cost.totalUsd, 12);
  });
});

describe('the constrained-decoding canary', () => {
  it('is clean when the canary comes back', async () => {
    server.use(http.post(ENDPOINT, () => respondWith(perfectAnswer(true))));
    const outcome = await runEval({
      version: V2_LOCALE,
      documentIds: [firstId],
      client: noSleep(),
      concurrency: 1,
    });
    expect((await scoreRun(outcome, V2_LOCALE.id)).outcomes.canaryFailures).toBe(0);
  });

  it('is flagged when a schema was sent and no canary came back', async () => {
    // A 200 is not evidence the grammar ran. Without the canary the run would
    // publish accuracy figures from an unconstrained generation and nothing
    // would say so.
    server.use(http.post(ENDPOINT, () => respondWith(perfectAnswer(false))));
    const outcome = await runEval({
      version: V2_LOCALE,
      documentIds: [firstId],
      client: noSleep(),
      concurrency: 1,
    });
    expect((await scoreRun(outcome, V2_LOCALE.id)).outcomes.canaryFailures).toBe(1);
  });

  it('is never flagged for the version that sends no schema', async () => {
    server.use(http.post(ENDPOINT, () => respondWith(perfectAnswer(false))));
    const outcome = await runEval({
      version: V0_NAIVE,
      documentIds: [firstId],
      client: noSleep(),
      concurrency: 1,
    });
    expect((await scoreRun(outcome, V0_NAIVE.id)).outcomes.canaryFailures).toBe(0);
  });
});

describe('failures are recorded, not thrown', () => {
  it('scores an unparseable response as a document of nulls', async () => {
    // Dropping the document instead would quietly raise the accuracy of a
    // version that fails often, which is the opposite of what the column
    // should do.
    server.use(
      http.post(ENDPOINT, () =>
        HttpResponse.json({
          candidates: [
            { finishReason: 'STOP', content: { parts: [{ text: 'I cannot read this.' }] } },
          ],
          usageMetadata: { promptTokenCount: 100 },
        }),
      ),
    );
    const outcome = await runEval({
      version: V0_NAIVE,
      documentIds: [firstId],
      client: noSleep(),
      concurrency: 1,
    });
    const result = await scoreRun(outcome, V0_NAIVE.id);
    expect(result.outcomes.byOutcome['parse_failure']).toBe(1);
    expect(result.metrics.n).toBe(1);
    expect(result.metrics.omissionRate).toBeGreaterThan(0);
  });

  it('records a refusal as its own outcome rather than as an empty answer', async () => {
    server.use(
      http.post(ENDPOINT, () =>
        HttpResponse.json({ candidates: [{ finishReason: 'SAFETY' }], usageMetadata: {} }),
      ),
    );
    const outcome = await runEval({
      version: V0_NAIVE,
      documentIds: [firstId],
      client: noSleep(),
      concurrency: 1,
    });
    const result = await scoreRun(outcome, V0_NAIVE.id);
    expect(result.outcomes.byOutcome['refused']).toBe(1);
  });
});

describe('routing escalates on a failed verification check, not on confidence', () => {
  it('does not escalate when the cheap answer verifies', async () => {
    server.use(http.post(ENDPOINT, () => respondWith(perfectAnswer(true))));
    const outcome = await runEval({
      version: V3_ROUTED,
      documentIds: [firstId],
      client: noSleep(),
      concurrency: 1,
    });
    expect(outcome.results[0]?.attempts[0]?.escalated).toBe(false);
    expect(outcome.calls).toHaveLength(1);
    expect(outcome.calls[0]?.modelId).toBe(V3_ROUTED.models[0]);
  });

  it('escalates when the IBAN checksum fails, and says so', async () => {
    // The checksum is the routing signal, not a scoring convenience. That is
    // what makes the choice of document type load-bearing for the
    // architecture rather than cosmetic.
    let calls = 0;
    server.use(
      http.post(ENDPOINT, () => {
        calls += 1;
        const answer = perfectAnswer(true);
        if (calls === 1) answer['beneficiaryIban'] = 'SA0480000000608010167519';
        return respondWith(answer);
      }),
    );
    const outcome = await runEval({
      version: V3_ROUTED,
      documentIds: [firstId],
      client: noSleep(),
      concurrency: 1,
    });
    const attempt = outcome.results[0]?.attempts[0];
    expect(attempt?.escalated).toBe(true);
    expect(attempt?.escalationReasons.join(' ')).toContain('iban_mod97');
    expect(outcome.calls).toHaveLength(2);
    expect(outcome.calls[1]?.modelId).toBe(V3_ROUTED.models[1]);
    expect(outcome.calls[1]?.escalatedFrom).toBe(V3_ROUTED.models[0]);
  });

  it('uses the escalated answer even though it could have kept the better one', async () => {
    // Picking whichever of the two answers verifies better would be choosing
    // with information production does not have, and would make the accuracy
    // column describe an oracle.
    let calls = 0;
    server.use(
      http.post(ENDPOINT, () => {
        calls += 1;
        const answer = perfectAnswer(true);
        if (calls === 1) answer['beneficiaryIban'] = 'SA0480000000608010167519';
        else answer['beneficiaryName'] = 'Someone Else Entirely';
        return respondWith(answer);
      }),
    );
    const outcome = await runEval({
      version: V3_ROUTED,
      documentIds: [firstId],
      client: noSleep(),
      concurrency: 1,
    });
    expect(outcome.results[0]?.attempts[0]?.output?.beneficiaryName).toBe('Someone Else Entirely');
  });
});

describe('the run record', () => {
  it('carries a complete provenance header', async () => {
    server.use(http.post(ENDPOINT, () => respondWith(perfectAnswer(true))));
    const outcome = await runEval({
      version: V2_LOCALE,
      documentIds: [firstId],
      client: noSleep(),
      concurrency: 3,
    });
    const result = await scoreRun(outcome, V2_LOCALE.id);
    expect(result.provenance.corpusHash).toBe(manifest.corpusHash);
    expect(result.provenance.concurrency).toBe(3);
    expect(result.provenance.profileHash).toHaveLength(64);
    expect(result.provenance.schemaHash).toBe(V2_LOCALE.schemaHash);
    expect(result.provenance.thinkingLevel).toBe('LOW');
  });

  it('keeps repeats as one cluster rather than as separate documents', async () => {
    server.use(http.post(ENDPOINT, () => respondWith(perfectAnswer(true))));
    const outcome = await runEval({
      version: V2_LOCALE,
      documentIds: [firstId],
      repeats: 3,
      client: noSleep(),
      concurrency: 1,
    });
    const result = await scoreRun(outcome, V2_LOCALE.id);
    // Three calls, one document. An interval computed over three "documents"
    // would be a third too narrow.
    expect(outcome.calls).toHaveLength(3);
    expect(result.metrics.n).toBe(1);
    expect(result.provenance.repeats).toBe(3);
  });
});
