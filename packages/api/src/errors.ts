import { TRPCError } from '@trpc/server';

/**
 * Model-API failure as an **expected condition**, surfaced as a typed error.
 *
 * A bare 500 tells a caller nothing they can act on, and on this API most
 * failures are both predictable and individually actionable: a timeout is
 * worth retrying, a refusal is not, a spend cap means stop, and a rate limit
 * means wait. Collapsing them loses exactly the information that decides what
 * the caller should do next.
 *
 * Refusals on non-English content deserve their own code rather than sharing
 * one with safety blocks. On a workload that is half Arabic it is a plausible
 * and measurable class, and a caller who sees it should be told the language
 * was the problem rather than guessing that their document was objectionable.
 */

export type ExtractionFailure =
  | 'timeout'
  | 'rate_limited'
  | 'spend_capped'
  | 'refused'
  | 'language_refusal'
  | 'truncated'
  | 'parse_failure'
  | 'schema_rejected'
  | 'transport_error'
  | 'other';

interface FailureShape {
  code: TRPCError['code'];
  message: string;
  /** Whether the same request, unchanged, might succeed later. */
  retryable: boolean;
}

const FAILURES: Readonly<Record<ExtractionFailure, FailureShape>> = {
  timeout: {
    code: 'TIMEOUT',
    message:
      'The model did not respond within the timeout. The abort is client-side: generation may have continued and been billed.',
    retryable: true,
  },
  rate_limited: {
    code: 'TOO_MANY_REQUESTS',
    message:
      'The model provider rate-limited the request. This may be a throughput limit or a rolling spend cap; the provider does not reliably distinguish them.',
    retryable: true,
  },
  spend_capped: {
    code: 'FORBIDDEN',
    message: 'The run exceeded its configured spend ceiling and was stopped deliberately.',
    retryable: false,
  },
  refused: {
    code: 'UNPROCESSABLE_CONTENT',
    message: 'The model declined to answer for this document.',
    retryable: false,
  },
  language_refusal: {
    code: 'UNPROCESSABLE_CONTENT',
    message:
      'The model declined to answer, citing the language of the document. This is its own outcome class, not a safety block.',
    retryable: false,
  },
  truncated: {
    code: 'UNPROCESSABLE_CONTENT',
    message:
      'The response hit the output ceiling while reasoning and returned nothing usable. This is a budget outcome, not a malformed answer.',
    retryable: true,
  },
  parse_failure: {
    code: 'UNPROCESSABLE_CONTENT',
    message: 'The model returned text that is not valid JSON for the extraction schema.',
    retryable: true,
  },
  schema_rejected: {
    code: 'INTERNAL_SERVER_ERROR',
    message:
      'The provider rejected the request schema before generating. This is a configuration problem on our side; retrying will not help.',
    retryable: false,
  },
  transport_error: {
    code: 'BAD_GATEWAY',
    message: 'The request to the model provider failed in transport.',
    retryable: true,
  },
  other: {
    code: 'INTERNAL_SERVER_ERROR',
    message: 'The extraction failed for an unclassified reason.',
    retryable: false,
  },
};

export function extractionError(failure: ExtractionFailure, detail?: string): TRPCError {
  const shape = FAILURES[failure];
  return new TRPCError({
    code: shape.code,
    message: detail === undefined ? shape.message : `${shape.message} ${detail}`,
    cause: { failure, retryable: shape.retryable },
  });
}

export function isRetryable(failure: ExtractionFailure): boolean {
  return FAILURES[failure].retryable;
}

export const FAILURE_CODES = FAILURES;
