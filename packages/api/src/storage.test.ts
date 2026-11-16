import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetApiEnvCache } from './env.ts';
import { ACCEPTED_MIME_TYPES, isAcceptedMimeType, presignUpload } from './storage.ts';

const TEST_ENV = {
  DATABASE_URL: 'postgres://localhost/test',
  REDIS_URL: 'redis://localhost',
  S3_ENDPOINT: 'http://127.0.0.1:9100',
  S3_BUCKET: 'qiyas-test',
  S3_ACCESS_KEY_ID: 'test',
  S3_SECRET_ACCESS_KEY: 'test-secret',
  MAX_UPLOAD_BYTES: '1048576',
};

beforeEach(() => {
  for (const [key, value] of Object.entries(TEST_ENV)) process.env[key] = value;
  resetApiEnvCache();
});

afterEach(() => {
  for (const key of Object.keys(TEST_ENV)) delete process.env[key];
  resetApiEnvCache();
});

describe('accepted media types', () => {
  it('is a closed list', () => {
    expect([...ACCEPTED_MIME_TYPES]).toEqual(['image/png', 'image/jpeg', 'image/webp']);
    expect(isAcceptedMimeType('application/pdf')).toBe(false);
    expect(isAcceptedMimeType('image/png')).toBe(true);
  });
});

describe('the presigned upload', () => {
  it('generates the key server-side', async () => {
    // A client-supplied key is a path-traversal and an overwrite primitive in
    // one, and there is no reason to accept one: the client does not care what
    // the object is called.
    const upload = await presignUpload({ mimeType: 'image/png', bytes: 1_000 });
    expect(upload.storageKey).toMatch(/^documents\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\.png$/);
  });

  it('gives two uploads different keys', async () => {
    const a = await presignUpload({ mimeType: 'image/jpeg', bytes: 10 });
    const b = await presignUpload({ mimeType: 'image/jpeg', bytes: 10 });
    expect(a.storageKey).not.toBe(b.storageKey);
  });

  it('matches the extension to the declared type', async () => {
    expect((await presignUpload({ mimeType: 'image/jpeg', bytes: 10 })).storageKey).toMatch(
      /\.jpg$/,
    );
    expect((await presignUpload({ mimeType: 'image/webp', bytes: 10 })).storageKey).toMatch(
      /\.webp$/,
    );
  });

  it('refuses a document over the limit before minting a URL', async () => {
    await expect(presignUpload({ mimeType: 'image/png', bytes: 2_000_000 })).rejects.toThrow(
      RangeError,
    );
  });

  it('signs the content length, so storage rejects an oversized upload itself', async () => {
    // Otherwise the bytes arrive first and are rejected afterwards, which is
    // the expensive order to do it in.
    const upload = await presignUpload({ mimeType: 'image/png', bytes: 1_234 });
    expect(upload.requiredHeaders['content-length']).toBe('1234');
    expect(upload.requiredHeaders['content-type']).toBe('image/png');
  });

  it('returns a signed URL that expires', async () => {
    const upload = await presignUpload({ mimeType: 'image/png', bytes: 10 });
    expect(upload.url).toContain('X-Amz-Signature');
    expect(upload.url).toContain('X-Amz-Expires');
    expect(upload.expiresInSeconds).toBe(300);
  });

  it('points at the configured bucket in path style, as MinIO requires', async () => {
    const upload = await presignUpload({ mimeType: 'image/png', bytes: 10 });
    expect(upload.url).toContain('/qiyas-test/');
  });
});
