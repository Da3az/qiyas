import * as z from 'zod';

/**
 * Environment validated once, at boot.
 *
 * The harness is the only thing in this repo that can spend money, so its
 * configuration fails loudly at startup rather than halfway through a sweep
 * with a hundred documents already billed.
 */

const envSchema = z.object({
  /**
   * Absent is legal. Everything except a live model call works without it —
   * the generator, the scorer, the majority-class baseline, every unit test.
   * The commands that need it check `requireApiKey()` and say so by name.
   */
  GEMINI_API_KEY: z.string().min(1).optional(),

  /**
   * Set by the Vitest config for the whole unit suite. When set, constructing
   * a provider client throws. This is the mechanism behind "unit tests never
   * hit the network" — a convention nobody enforces is a convention that gets
   * broken by the first test that finds mocking inconvenient.
   */
  QIYAS_NO_NETWORK: z.coerce.boolean().default(false),

  /**
   * Hard spend ceiling per run, in US dollars.
   *
   * The harness aborts the moment the cost accumulated from recorded tokens
   * crosses this, so a loop bug cannot drain the account. It is deliberately
   * low by default: a full 200-document sweep on the strong model is well
   * under a dollar, so anything approaching this number means something is
   * wrong rather than that the sweep is large.
   *
   * This is the harness's own guard and is separate from the provider's
   * rolling ten-minute spend cap, which surfaces as a 429 indistinguishable
   * from ordinary throttling.
   */
  QIYAS_SPEND_CEILING_USD: z.coerce.number().positive().default(5),

  /**
   * Concurrent in-flight model calls.
   *
   * Recorded into every run record and published alongside latency, because a
   * latency figure without its concurrency level is meaningless: a serial run
   * measures model latency, a concurrent run measures model latency plus our
   * own queueing and rate-limit backoff.
   */
  QIYAS_CONCURRENCY: z.coerce.number().int().positive().max(64).default(4),

  /** Per-request timeout. A timeout is its own outcome class, not a failure. */
  QIYAS_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),

  /** Where run records are written. Gitignored; published numbers go to docs/evidence. */
  QIYAS_RUN_DIR: z.string().default('.runs'),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | null = null;

export class EnvError extends Error {
  constructor(issues: string) {
    super(`invalid harness environment:\n${issues}`);
    this.name = 'EnvError';
  }
}

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new EnvError(issues);
  }
  return parsed.data;
}

export function env(): Env {
  cached ??= loadEnv();
  return cached;
}

/** Test-only hook; production code calls `env()`. */
export function resetEnvCache(): void {
  cached = null;
}

export class MissingApiKeyError extends Error {
  constructor(command: string) {
    super(
      `${command} needs GEMINI_API_KEY. Put it in .env at the repo root; see the README under "What is not run yet" for how to obtain one and which usage tier the sweeps assume.`,
    );
    this.name = 'MissingApiKeyError';
  }
}

export class NetworkDisabledError extends Error {
  constructor() {
    super(
      'QIYAS_NO_NETWORK is set, so no provider client may be constructed. Unit tests mock the provider with MSW; live calls belong in `pnpm evals`.',
    );
    this.name = 'NetworkDisabledError';
  }
}

export function requireApiKey(command: string): string {
  const e = env();
  if (e.QIYAS_NO_NETWORK) throw new NetworkDisabledError();
  if (e.GEMINI_API_KEY === undefined) throw new MissingApiKeyError(command);
  return e.GEMINI_API_KEY;
}
