import { randomUUID } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { apiEnv } from './env.ts';

/**
 * Object storage, reached by presigned URL.
 *
 * **The binary never passes through the API process.** The browser PUTs
 * straight to storage and then tells us the key. tRPC is JSON-RPC over HTTP,
 * so a document sent through it would have to be base64 — a third more bytes
 * on the wire, and a synchronous parse of the whole payload on the event loop
 * for every upload. File upload is the one thing tRPC should not carry, and a
 * presigned URL is how it avoids having to.
 *
 * S3-compatible rather than S3-specific: the same code runs against MinIO
 * locally and against S3, R2 or B2 in a deployment, so the target is a config
 * change rather than a code change.
 */

let client: S3Client | null = null;

function s3(): S3Client {
  if (client === null) {
    const env = apiEnv();
    client = new S3Client({
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION,
      // MinIO addresses buckets by path; most hosted services use a subdomain.
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
      credentials: {
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      },
    });
  }
  return client;
}

export const ACCEPTED_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type AcceptedMimeType = (typeof ACCEPTED_MIME_TYPES)[number];

export function isAcceptedMimeType(value: string): value is AcceptedMimeType {
  return (ACCEPTED_MIME_TYPES as readonly string[]).includes(value);
}

export interface PresignedUpload {
  /** Where the browser PUTs the bytes. */
  url: string;
  /** The key to hand back when enqueuing, so the server never trusts a path. */
  storageKey: string;
  expiresInSeconds: number;
  /** Headers the browser must send, or the signature will not match. */
  requiredHeaders: Record<string, string>;
}

/**
 * Mint an upload URL.
 *
 * The key is generated here, never taken from the client. A client-supplied
 * key is a path-traversal and an overwrite primitive in one, and there is no
 * reason to accept one: the client does not care what the object is called.
 *
 * `ContentLength` is in the signature, so an upload larger than the declared
 * size is rejected by storage rather than by us after the bytes have arrived.
 */
export async function presignUpload(options: {
  mimeType: AcceptedMimeType;
  bytes: number;
}): Promise<PresignedUpload> {
  const env = apiEnv();
  if (options.bytes > env.MAX_UPLOAD_BYTES) {
    throw new RangeError(
      `document is ${options.bytes} bytes; the limit is ${env.MAX_UPLOAD_BYTES}`,
    );
  }

  const extension =
    options.mimeType === 'image/png' ? 'png' : options.mimeType === 'image/webp' ? 'webp' : 'jpg';
  const storageKey = `documents/${new Date().toISOString().slice(0, 10)}/${randomUUID()}.${extension}`;

  const url = await getSignedUrl(
    s3(),
    new PutObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: storageKey,
      ContentType: options.mimeType,
      ContentLength: options.bytes,
    }),
    { expiresIn: env.UPLOAD_URL_TTL_SECONDS },
  );

  return {
    url,
    storageKey,
    expiresInSeconds: env.UPLOAD_URL_TTL_SECONDS,
    requiredHeaders: {
      'content-type': options.mimeType,
      'content-length': String(options.bytes),
    },
  };
}

/** Read an object back, for the worker. */
export async function readObject(storageKey: string): Promise<Buffer> {
  const response = await s3().send(
    new GetObjectCommand({ Bucket: apiEnv().S3_BUCKET, Key: storageKey }),
  );
  const body = response.Body;
  if (body === undefined) throw new Error(`object ${storageKey} has no body`);
  const chunks: Buffer[] = [];
  for await (const chunk of body as AsyncIterable<Uint8Array>) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** A short-lived read URL, so the dashboard can show the page image. */
export async function presignRead(storageKey: string, seconds = 300): Promise<string> {
  return getSignedUrl(s3(), new GetObjectCommand({ Bucket: apiEnv().S3_BUCKET, Key: storageKey }), {
    expiresIn: seconds,
  });
}
