/**
 * The evidence files, imported at build time.
 *
 * The dashboard reads its numbers from the committed evidence rather than from
 * the API, which has two consequences worth having. The eval pages work with
 * no service and no database running — a reader cloning the repository sees
 * the table immediately. And the numbers on screen are, by construction, the
 * same ones in `docs/evidence/`, because they are literally the same files.
 *
 * Only the playground and the run detail page need the API, because only they
 * are about a document somebody just uploaded.
 */
// The import attribute is the standard form and is required under nodenext,
// which is what the repository typechecks against. Vite handles it natively.
import majorityClass from '@evidence/majority-class.json' with { type: 'json' };

export interface EvidenceInterval {
  point: number;
  lower: number;
  upper: number;
  halfWidthPoints: number;
  method: string;
  n: number;
}

export interface EvidenceSlice {
  dimension: string;
  value: string;
  n: number;
  metrics: Record<string, number>;
  interval: EvidenceInterval;
  underpowered: boolean;
}

export interface EvidenceFile {
  provenance: Record<string, unknown> & {
    version: string;
    corpusHash: string;
    profileHash: string;
    n: number;
    repeats: number;
    concurrency: number;
    priceAsOf: string;
    models: string[];
    thinkingLevel: string;
    startedAt: string;
  };
  metrics: {
    n: number;
    fieldAccuracy: number;
    unweightedFieldAccuracy: number;
    microFieldAccuracy: number;
    hallucinationRate: number;
    omissionRate: number;
    plausibleSubstitutionRate: number;
    localisationAccuracy: number;
    meanIou: number;
    meanTransposedIou: number;
  };
  interval: EvidenceInterval;
  naiveInterval: EvidenceInterval;
  perField: Record<string, { accuracy: number; n: number }>;
  slices: Record<string, EvidenceSlice[]>;
  perDocument: Array<{
    documentId: string;
    weighted: number;
    fabricated: number;
    fabricationOpportunities: number;
    omitted: number;
    presentFields: number;
    localisation: number;
    costUsd: number;
    fieldCorrect: Record<string, boolean>;
  }>;
  cost: {
    totalUsd: number;
    perDocumentUsd: number;
    inputTokens: number;
    cachedTokens: number;
    outputTokens: number;
    thinkingTokens: number;
  };
  latency: {
    modelMs: { p50: number; p95: number; p99: number; n: number };
    documentsPerMinute: number | null;
    rateLimitedRequests: number;
    timedOutRequests: number;
  };
  outcomes: { byOutcome: Record<string, number>; canaryFailures: number };
  orientation: { meanIou: number; meanTransposedIou: number; conventionLikelyWrong: boolean };
}

/**
 * Rows in table order.
 *
 * A version with no evidence file yet is listed as pending rather than
 * omitted. Dropping it would let the table imply the project only ever
 * measured what it has finished measuring.
 */
export interface TableRow {
  id: string;
  label: string;
  intervention: string;
  evidence: EvidenceFile | null;
}

const LOADED: Record<string, EvidenceFile | undefined> = {
  'majority-class': majorityClass,
};

export const VERSION_ROWS: TableRow[] = [
  {
    id: 'majority-class',
    label: 'majority-class baseline',
    intervention: 'never looks at the document; zero model calls',
    evidence: LOADED['majority-class'] ?? null,
  },
  {
    id: 'v0',
    label: 'v0 — idiomatic naive prompt',
    intervention: 'prose prompt, no schema, no validation, no locale handling',
    evidence: LOADED['v0'] ?? null,
  },
  {
    id: 'v1',
    label: 'v1 — constrained decoding',
    intervention: 'adds a sanitised response schema and local validation',
    evidence: LOADED['v1'] ?? null,
  },
  {
    id: 'v2',
    label: 'v2 — Arabic normalisation',
    intervention: 'adds the locale chain, Hijri dates and the currency lexicon',
    evidence: LOADED['v2'] ?? null,
  },
  {
    id: 'v3',
    label: 'v3 — cheap-model-first routing',
    intervention: 'cheap model first, escalating on a failed verification check',
    evidence: LOADED['v3'] ?? null,
  },
];

export function rowsWithEvidence(): TableRow[] {
  return VERSION_ROWS.filter((r) => r.evidence !== null);
}

export const BASELINE = LOADED['majority-class'] ?? null;
