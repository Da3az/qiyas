import process from 'node:process';
import * as z from 'zod';

/**
 * Service configuration, validated at boot.
 *
 * Fail here, not mid-request. A service that starts with a missing database
 * URL and discovers it on the first upload has turned a configuration error
 * into an incident.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3001),
  HOST: z.string().default('127.0.0.1'),

  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),

  /**
   * S3-compatible object storage.
   *
   * Presigned PUT keeps document binary out of tRPC entirely. tRPC is JSON-RPC
   * over HTTP: a base64 payload through it would inflate the bytes by a third
   * and block the event loop on parse for the duration of every upload.
   */
  S3_ENDPOINT: z.string().min(1),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  /** MinIO needs path-style addressing; most hosted S3-compatible services do not. */
  S3_FORCE_PATH_STYLE: z.coerce.boolean().default(true),

  /** How long a presigned upload URL stays valid. */
  UPLOAD_URL_TTL_SECONDS: z.coerce.number().int().positive().max(3_600).default(300),
  /** Largest document accepted, enforced in the presigned policy and again on ingest. */
  MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(20 * 1024 * 1024),

  /** Requests per minute per client, before the limiter responds 429. */
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(60),

  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),
  OTEL_SERVICE_NAME: z.string().default('qiyas-api'),
});

export type ApiEnv = z.infer<typeof envSchema>;

let cached: ApiEnv | null = null;

export class ApiEnvError extends Error {
  constructor(issues: string) {
    super(`invalid service environment:\n${issues}`);
    this.name = 'ApiEnvError';
  }
}

export function loadApiEnv(source: Record<string, string | undefined> = process.env): ApiEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new ApiEnvError(
      parsed.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n'),
    );
  }
  return parsed.data;
}

export function apiEnv(): ApiEnv {
  cached ??= loadApiEnv();
  return cached;
}

export function resetApiEnvCache(): void {
  cached = null;
}
