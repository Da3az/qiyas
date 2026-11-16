import { Queue, QueueEvents } from 'bullmq';
import { Redis } from 'ioredis';
import { apiEnv } from './env.ts';

/**
 * The extraction queue.
 *
 * **BullMQ, not a log-based broker, and the distinction is the point.**
 * "Extract this document" is a *job*: it has exactly one owner, a retry
 * policy, a dead-letter destination, and a result somebody is waiting for. It
 * is not an event — nothing else in the system is interested that it happened,
 * and nobody will ever want to replay the last week of them from an offset.
 *
 * Reaching for a log-based broker here would buy partitioned ordered replay,
 * which this workload has no use for, and would cost the two things it does
 * need: per-job retry state and a place for a job that will never succeed.
 */

export const EXTRACTION_QUEUE = 'qiyas.extraction';
export const DEAD_LETTER_QUEUE = 'qiyas.extraction.dead';

export interface ExtractionJobData {
  jobId: string;
  documentId: string;
  storageKey: string;
  mimeType: string;
  version: string;
}

let connection: Redis | null = null;
let queue: Queue<ExtractionJobData> | null = null;
let deadLetter: Queue<ExtractionJobData & { reason: string }> | null = null;

function redis(): Redis {
  connection ??= new Redis(apiEnv().REDIS_URL, {
    // BullMQ requires this: with a retry limit, a blocking command that is
    // interrupted would throw instead of reconnecting, and workers would stop
    // consuming after a brief network blip.
    maxRetriesPerRequest: null,
  });
  return connection;
}

export function extractionQueue(): Queue<ExtractionJobData> {
  queue ??= new Queue<ExtractionJobData>(EXTRACTION_QUEUE, {
    connection: redis(),
    defaultJobOptions: {
      // Three attempts with exponential backoff. A model-API failure is an
      // expected condition — overload, a timeout, a 429 — and most of those
      // succeed on a retry. The ones that do not are typed and not retried at
      // all, by the provider client, before BullMQ ever sees them.
      attempts: 3,
      backoff: { type: 'exponential', delay: 2_000 },
      // Completed jobs are kept briefly so a client polling a result finds it;
      // the durable record is in Postgres, not here.
      removeOnComplete: { age: 3_600, count: 1_000 },
      // Failed jobs are kept far longer: they are the thing somebody needs to
      // look at, and a queue that discards its failures is a queue that cannot
      // be debugged.
      removeOnFail: { age: 7 * 24 * 3_600 },
    },
  });
  return queue;
}

export function deadLetterQueue(): Queue<ExtractionJobData & { reason: string }> {
  deadLetter ??= new Queue<ExtractionJobData & { reason: string }>(DEAD_LETTER_QUEUE, {
    connection: redis(),
    defaultJobOptions: { removeOnComplete: false, removeOnFail: false },
  });
  return deadLetter;
}

export function queueEvents(): QueueEvents {
  return new QueueEvents(EXTRACTION_QUEUE, { connection: redis() });
}

/**
 * Enqueue an extraction.
 *
 * **The job id is the job's own primary key**, which makes enqueueing
 * idempotent: a retried request, a double-clicked button or a redelivered
 * webhook produces the same id, and BullMQ refuses the duplicate rather than
 * running the extraction twice and billing for both.
 */
export async function enqueueExtraction(data: ExtractionJobData): Promise<string> {
  const job = await extractionQueue().add('extract', data, { jobId: data.jobId });
  return job.id ?? data.jobId;
}

export async function closeQueue(): Promise<void> {
  await queue?.close();
  await deadLetter?.close();
  await connection?.quit();
  queue = null;
  deadLetter = null;
  connection = null;
}
