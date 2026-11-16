import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { NetworkDisabledError, resetEnvCache } from '../env.ts';
import { ProviderClient, extractText, readTokens } from './client.ts';
import {
  RateLimitedError,
  RefusedError,
  SchemaRejectedError,
  classifyThrown,
} from './errors.ts';

/**
 * The provider client, against a mocked endpoint.
 *
 * `QIYAS_NO_NETWORK` is cleared here deliberately and MSW intercepts every
 * request, so nothing reaches a real model. That flag exists to stop an
 * *accidental* call; a test that disables it and installs an interceptor in
 * the same breath is not an accident. One test below re-enables it to prove
 * the gate still works.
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

interface CandidateOptions {
  finishReason?: string;
  parts?: Array<{ text?: string; thought?: boolean }>;
  usage?: Record<string, number>;
}

function reply(options: CandidateOptions) {
  return HttpResponse.json({
    candidates: [
      {
        finishReason: options.finishReason ?? 'STOP',
        content: options.parts === undefined ? undefined : { parts: options.parts },
      },
    ],
    usageMetadata: options.usage,
    modelVersion: 'gemini-4-hydrogen-001',
  });
}

const request = {
  modelId: 'gemini-4-hydrogen' as const,
  prompt: 'extract the fields',
  image: { data: Buffer.from('not-a-real-png'), mimeType: 'image/png' },
  schema: null,
  schemaHash: null,
};

const noSleep = { sleep: async () => {} };

describe('a healthy response', () => {
  it('returns the text and the recorded tokens', async () => {
    server.use(
      http.post(ENDPOINT, () =>
        reply({
          parts: [{ text: '{"amount":"100.00"}' }],
          usage: {
            promptTokenCount: 1_500,
            candidatesTokenCount: 200,
            thoughtsTokenCount: 800,
            totalTokenCount: 2_500,
          },
        }),
      ),
    );
    const result = await new ProviderClient(noSleep).generate(request);
    expect(result.outcome).toBe('ok');
    expect(result.text).toBe('{"amount":"100.00"}');
    expect(result.tokens.thoughtsTokenCount).toBe(800);
    expect(result.attempt).toBe(1);
    expect(result.afterRateLimit).toBe(false);
  });

  it('computes cost from the recorded tokens, counting thinking as output', async () => {
    server.use(
      http.post(ENDPOINT, () =>
        reply({
          parts: [{ text: 'ok' }],
          usage: { promptTokenCount: 1_000_000, candidatesTokenCount: 0, thoughtsTokenCount: 0 },
        }),
      ),
    );
    const result = await new ProviderClient(noSleep).generate(request);
    // 1M input tokens at $1.50 per 1M.
    expect(result.costUsd).toBeCloseTo(1.5, 6);
  });

  it('skips thought parts rather than returning them as the answer', async () => {
    server.use(
      http.post(ENDPOINT, () =>
        reply({ parts: [{ text: 'reasoning...', thought: true }, { text: '{"a":1}' }] }),
      ),
    );
    const result = await new ProviderClient(noSleep).generate(request);
    expect(result.text).toBe('{"a":1}');
  });
});

describe('success and empty are not mutually exclusive', () => {
  it('classifies STOP with no parts as empty, not as ok', async () => {
    // Reproduced provider behaviour: finishReason STOP, an empty candidate,
    // zero output tokens. Treating STOP as sufficient would record this as a
    // successful extraction of nothing.
    server.use(http.post(ENDPOINT, () => reply({ finishReason: 'STOP' })));
    const result = await new ProviderClient(noSleep).generate(request);
    expect(result.outcome).toBe('empty');
    expect(result.text).toBeNull();
  });

  it('classifies STOP with an empty-text part as empty', async () => {
    server.use(http.post(ENDPOINT, () => reply({ finishReason: 'STOP', parts: [{ text: '' }] })));
    expect((await new ProviderClient(noSleep).generate(request)).outcome).toBe('empty');
  });
});

describe('truncation is not a parse failure', () => {
  it('classifies MAX_TOKENS as truncated even with no output at all', async () => {
    // maxOutputTokens is shared between thinking and output, so hitting it
    // mid-reasoning returns empty output that looks exactly like unparseable
    // JSON. Misattributing it would corrupt parse-failure rate, which is the
    // one metric v1 drives to zero by construction.
    server.use(
      http.post(ENDPOINT, () =>
        reply({ finishReason: 'MAX_TOKENS', usage: { thoughtsTokenCount: 32_768 } }),
      ),
    );
    const result = await new ProviderClient(noSleep).generate(request);
    expect(result.outcome).toBe('truncated');
    expect(result.tokens.thoughtsTokenCount).toBe(32_768);
  });
});

describe('refusals', () => {
  it('raises a typed refusal rather than returning an empty answer', async () => {
    // A refusal counted as a successful empty extraction is a bug with a real
    // precedent in a first-party library.
    server.use(http.post(ENDPOINT, () => reply({ finishReason: 'SAFETY' })));
    await expect(new ProviderClient(noSleep).generate(request)).rejects.toBeInstanceOf(
      RefusedError,
    );
  });

  it('keeps a language refusal as its own class, which matters on a half-Arabic corpus', async () => {
    server.use(http.post(ENDPOINT, () => reply({ finishReason: 'LANGUAGE' })));
    try {
      await new ProviderClient(noSleep).generate(request);
      expect.unreachable('should have thrown');
    } catch (error) {
      expect((error as RefusedError).outcome).toBe('language_refusal');
    }
  });

  it('does not retry a refusal', async () => {
    let calls = 0;
    server.use(
      http.post(ENDPOINT, () => {
        calls += 1;
        return reply({ finishReason: 'PROHIBITED_CONTENT' });
      }),
    );
    await expect(new ProviderClient(noSleep).generate(request)).rejects.toThrow();
    expect(calls).toBe(1);
  });
});

describe('rate limiting', () => {
  it('retries and records that the call was rate-limited', async () => {
    // The flag matters because a retried request's latency includes our own
    // backoff, so it is excluded from the published model-latency series.
    let calls = 0;
    server.use(
      http.post(ENDPOINT, () => {
        calls += 1;
        if (calls === 1) {
          return HttpResponse.json(
            { error: { code: 429, message: 'RESOURCE_EXHAUSTED' } },
            { status: 429 },
          );
        }
        return reply({ parts: [{ text: 'ok' }] });
      }),
    );
    const result = await new ProviderClient(noSleep).generate(request);
    expect(result.afterRateLimit).toBe(true);
    expect(result.attempt).toBe(2);
  });

  it('gives up after the attempt budget rather than retrying forever', async () => {
    server.use(
      http.post(ENDPOINT, () =>
        HttpResponse.json({ error: { code: 429, message: 'RESOURCE_EXHAUSTED' } }, { status: 429 }),
      ),
    );
    await expect(
      new ProviderClient({ ...noSleep, maxAttempts: 2 }).generate(request),
    ).rejects.toBeInstanceOf(RateLimitedError);
  });
});

describe('a rejected schema is a pre-flight problem, not a retry', () => {
  it('raises a typed error carrying the schema hash', async () => {
    // The provider's rejection is a bare "invalid argument" naming no field,
    // so the hash is the only thread back to what was sent.
    server.use(
      http.post(ENDPOINT, () =>
        HttpResponse.json(
          { error: { code: 400, message: 'Request contains an invalid argument.' } },
          { status: 400 },
        ),
      ),
    );
    const client = new ProviderClient(noSleep);
    try {
      await client.generate({ ...request, schema: { type: 'object' }, schemaHash: 'abc123' });
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(SchemaRejectedError);
      expect((error as SchemaRejectedError).message).toContain('abc123');
      expect((error as SchemaRejectedError).retryable).toBe(false);
    }
  });

  it('does not retry it', async () => {
    let calls = 0;
    server.use(
      http.post(ENDPOINT, () => {
        calls += 1;
        return HttpResponse.json(
          { error: { code: 400, message: 'invalid argument' } },
          { status: 400 },
        );
      }),
    );
    await expect(
      new ProviderClient(noSleep).generate({ ...request, schema: {}, schemaHash: 'h' }),
    ).rejects.toThrow();
    expect(calls).toBe(1);
  });
});

describe('absent token fields are zero, never holes', () => {
  it('reads a response with no usage metadata at all', async () => {
    server.use(http.post(ENDPOINT, () => reply({ parts: [{ text: 'ok' }] })));
    const result = await new ProviderClient(noSleep).generate(request);
    expect(result.tokens.cachedContentTokenCount).toBe(0);
    expect(result.tokens.promptTokenCount).toBe(0);
    expect(Number.isFinite(result.costUsd)).toBe(true);
  });

  it('treats an omitted cached count as zero', () => {
    // The field is omitted entirely rather than set to 0 when nothing cached.
    expect(readTokens({ promptTokenCount: 10 }).cachedContentTokenCount).toBe(0);
    expect(readTokens(undefined).totalTokenCount).toBe(0);
  });
});

describe('the network gate', () => {
  it('refuses to construct a client while QIYAS_NO_NETWORK is set', () => {
    process.env['QIYAS_NO_NETWORK'] = '1';
    resetEnvCache();
    try {
      expect(() => new ProviderClient()).toThrow(NetworkDisabledError);
    } finally {
      delete process.env['QIYAS_NO_NETWORK'];
      resetEnvCache();
    }
  });
});

describe('error classification', () => {
  it('switches on status codes rather than instanceof', () => {
    // The SDK's bundler inlines its error classes per entry point, so an
    // instanceof check is silently false across the ESM/CJS boundary and
    // retry logic branching on it would quietly stop retrying.
    expect(classifyThrown({ status: 429, message: 'slow down' }, null).retryable).toBe(true);
    expect(classifyThrown({ status: 503, message: 'overloaded' }, null).outcome).toBe(
      'transport_error',
    );
    expect(classifyThrown({ message: 'got a 500 back' }, null).retryable).toBe(true);
  });

  it('reads a status out of the message when the shape does not carry one', () => {
    expect(classifyThrown({ message: 'request failed with 429' }, null).outcome).toBe(
      'rate_limited',
    );
  });

  it('does not call a 400 a schema rejection when no schema was sent', () => {
    expect(classifyThrown({ status: 400, message: 'invalid argument' }, null)).not.toBeInstanceOf(
      SchemaRejectedError,
    );
  });
});

describe('text extraction', () => {
  it('returns null rather than an empty string when there is nothing', () => {
    // Collapsing empty, blocked and truncated into "" is what turns a safety
    // refusal into a successful empty extraction.
    expect(extractText(undefined)).toBeNull();
    expect(extractText({ content: { parts: [] } })).toBeNull();
    expect(extractText({ content: { parts: [{ thought: true, text: 'thinking' }] } })).toBeNull();
  });

  it('joins multiple answer parts', () => {
    expect(extractText({ content: { parts: [{ text: '{"a":' }, { text: '1}' }] } })).toBe(
      '{"a":1}',
    );
  });
});
