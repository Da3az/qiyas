import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * The persisted model.
 *
 * The shape here follows one rule: **anything a published number depends on is
 * a column, not a log line.** A figure in the README has to be reconstructable
 * from stored rows, and a log that has rotated away is not evidence.
 */

export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Object-storage key. The binary never passes through the API process. */
    storageKey: text('storage_key').notNull(),
    mimeType: text('mime_type').notNull(),
    bytes: integer('bytes').notNull(),
    /**
     * Content hash, computed by the worker when it first reads the object.
     *
     * Also the idempotency key: re-uploading the same bytes should not produce
     * a second extraction, and without a content hash there is no way to tell
     * that it is the same document.
     */
    sha256: text('sha256'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('documents_sha256_idx').on(table.sha256)],
);

export const jobStatuses = ['queued', 'running', 'succeeded', 'failed'] as const;

export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    /** Which extractor version ran. Pinned per job so a row stays meaningful. */
    version: text('version').notNull(),
    status: text('status', { enum: jobStatuses }).notNull().default('queued'),
    /**
     * The typed failure class, when it failed.
     *
     * A model-API failure is an expected condition, not a 500: timeout,
     * overload, refusal, spend cap and schema rejection are distinct outcomes
     * and are surfaced as such rather than collapsed.
     */
    failureOutcome: text('failure_outcome'),
    error: text('error'),
    attempts: integer('attempts').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => [
    index('jobs_document_idx').on(table.documentId),
    index('jobs_status_idx').on(table.status),
  ],
);

export const extractions = pgTable(
  'extractions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    /** The validated extraction output, including the per-field boxes. */
    output: jsonb('output').notNull(),
    /** Which model produced the answer that was kept. */
    modelUsed: text('model_used').notNull(),
    /** True when a cheap-model answer failed verification and was escalated. */
    escalated: boolean('escalated').notNull().default(false),
    /** Why, in the router's own words. Empty when it did not escalate. */
    escalationReasons: jsonb('escalation_reasons').notNull().default([]),
    /**
     * The model-free verification results.
     *
     * Stored per extraction because they are the grounding-derived confidence
     * signal the dashboard's calibration page plots, and because they are what
     * a reviewer looks at first.
     */
    verification: jsonb('verification').notNull(),
    independentChecksPassed: integer('independent_checks_passed').notNull().default(0),
    independentChecksApplicable: integer('independent_checks_applicable').notNull().default(0),
    costUsd: doublePrecision('cost_usd').notNull(),
    latencyMs: integer('latency_ms').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('extractions_job_idx').on(table.jobId)],
);

/**
 * One row per model call, including retries and escalations.
 *
 * Persisted rather than logged. Cost is computed from these numbers, never
 * estimated, so they have to outlive a log retention window.
 */
export const callRecords = pgTable(
  'call_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    attempt: integer('attempt').notNull(),
    modelId: text('model_id').notNull(),
    thinkingLevel: text('thinking_level').notNull(),
    mediaResolution: text('media_resolution').notNull(),
    seed: integer('seed').notNull(),
    promptHash: text('prompt_hash').notNull(),
    schemaHash: text('schema_hash'),

    inputTokens: integer('input_tokens').notNull().default(0),
    cachedTokens: integer('cached_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    /** Additive to output tokens, not contained in them, and billed as output. */
    thinkingTokens: integer('thinking_tokens').notNull().default(0),

    finishReason: text('finish_reason'),
    /** The classified outcome. Truncation is never recorded as a parse failure. */
    outcome: text('outcome').notNull(),
    /** Which canary value came back, or null when the grammar was not applied. */
    canary: text('canary'),

    costUsd: doublePrecision('cost_usd').notNull(),
    /** Excludes our own rate-limit backoff, so the series measures the model. */
    modelLatencyMs: integer('model_latency_ms').notNull(),
    wallClockMs: integer('wall_clock_ms').notNull(),
    afterRateLimit: boolean('after_rate_limit').notNull().default(false),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('call_records_job_idx').on(table.jobId)],
);

/**
 * Published eval runs, for the dashboard's history.
 *
 * The provenance header is stored whole rather than flattened: it is the thing
 * that makes a number reconstructable, and splitting it across columns invites
 * a future migration to drop the field nobody thought mattered.
 */
export const evalRuns = pgTable(
  'eval_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    version: text('version').notNull(),
    corpusHash: text('corpus_hash').notNull(),
    profileHash: text('profile_hash').notNull(),
    provenance: jsonb('provenance').notNull(),
    metrics: jsonb('metrics').notNull(),
    interval: jsonb('interval').notNull(),
    slices: jsonb('slices').notNull(),
    costPerDocumentUsd: doublePrecision('cost_per_document_usd').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('eval_runs_version_idx').on(table.version, table.createdAt)],
);

export type Document = typeof documents.$inferSelect;
export type Job = typeof jobs.$inferSelect;
export type Extraction = typeof extractions.$inferSelect;
export type CallRecordRow = typeof callRecords.$inferSelect;
export type EvalRun = typeof evalRuns.$inferSelect;
