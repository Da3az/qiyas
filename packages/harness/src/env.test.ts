import { describe, expect, it } from 'vitest';
import {
  EnvError,
  loadEnv,
  MissingApiKeyError,
  NetworkDisabledError,
  requireApiKey,
  resetEnvCache,
} from './env.ts';

describe('env validation', () => {
  it('applies defaults so a bare environment still boots', () => {
    const e = loadEnv({});
    expect(e.QIYAS_CONCURRENCY).toBe(4);
    expect(e.QIYAS_SPEND_CEILING_USD).toBe(5);
    expect(e.GEMINI_API_KEY).toBeUndefined();
  });

  it('treats a missing API key as legal, because most of the project does not need one', () => {
    // The generator, the scorer, the majority-class baseline and every unit
    // test work without it. Only live model calls do not.
    expect(() => loadEnv({})).not.toThrow();
  });

  it('rejects a spend ceiling of zero rather than disabling the guard', () => {
    expect(() => loadEnv({ QIYAS_SPEND_CEILING_USD: '0' })).toThrow(EnvError);
    expect(() => loadEnv({ QIYAS_SPEND_CEILING_USD: '-1' })).toThrow(EnvError);
  });

  it('rejects a non-numeric spend ceiling instead of silently falling back', () => {
    expect(() => loadEnv({ QIYAS_SPEND_CEILING_USD: 'lots' })).toThrow(EnvError);
  });

  it('caps concurrency, because an unbounded value only buys rate-limit errors', () => {
    expect(() => loadEnv({ QIYAS_CONCURRENCY: '1000' })).toThrow(EnvError);
    expect(loadEnv({ QIYAS_CONCURRENCY: '16' }).QIYAS_CONCURRENCY).toBe(16);
  });

  it('names the offending variable in the error', () => {
    try {
      loadEnv({ QIYAS_CONCURRENCY: '0' });
      expect.unreachable('should have thrown');
    } catch (e) {
      expect((e as Error).message).toContain('QIYAS_CONCURRENCY');
    }
  });
});

describe('the network gate', () => {
  it('refuses a provider client while QIYAS_NO_NETWORK is set', () => {
    // This test suite itself runs with the flag set by the Vitest config, so
    // the assertion is also the proof that the gate is active.
    resetEnvCache();
    expect(() => requireApiKey('pnpm evals')).toThrow(NetworkDisabledError);
  });

  it('asks for the key by name, and points at how to get one', () => {
    const originalNoNetwork = process.env['QIYAS_NO_NETWORK'];
    const originalKey = process.env['GEMINI_API_KEY'];
    try {
      delete process.env['QIYAS_NO_NETWORK'];
      delete process.env['GEMINI_API_KEY'];
      resetEnvCache();
      expect(() => requireApiKey('pnpm evals')).toThrow(MissingApiKeyError);
      expect(() => requireApiKey('pnpm evals')).toThrow(/GEMINI_API_KEY/);
    } finally {
      if (originalNoNetwork !== undefined) process.env['QIYAS_NO_NETWORK'] = originalNoNetwork;
      if (originalKey !== undefined) process.env['GEMINI_API_KEY'] = originalKey;
      resetEnvCache();
    }
  });
});
