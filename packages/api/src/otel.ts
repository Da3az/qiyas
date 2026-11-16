import { SpanStatusCode, trace, type Span } from '@opentelemetry/api';
import type { CallRecord } from './telemetry-types.ts';

/**
 * Tracing for model calls.
 *
 * **The span attributes and the cost table are the same data.** That is not a
 * coincidence to be tidied up later — it is the design. A trace that records a
 * different set of numbers from the one the cost column is computed from gives
 * two sources of truth that will disagree, and the disagreement will be
 * discovered during an incident.
 *
 * So the attributes below are the per-call record set, named with the
 * semantic-convention prefixes where they exist and with our own where they do
 * not.
 */

const TRACER_NAME = 'qiyas.extraction';

export function tracer() {
  return trace.getTracer(TRACER_NAME);
}

export interface ModelSpanOptions {
  modelId: string;
  version: string;
  documentId: string;
  attempt: number;
  /** Set when this call is an escalation, so the trace shows the routing. */
  escalatedFrom?: string;
}

/**
 * Wrap one model call in a span.
 *
 * Retries and escalations each get their own span rather than being folded
 * into the parent. A job that took four seconds because it was retried twice
 * looks identical to one that took four seconds in a single slow call, unless
 * the attempts are separate spans — and those are very different problems.
 */
export async function withModelSpan<T>(
  options: ModelSpanOptions,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  return tracer().startActiveSpan(
    'model.generateContent',
    {
      attributes: {
        'gen_ai.system': 'google.gemini',
        'gen_ai.request.model': options.modelId,
        'qiyas.version': options.version,
        'qiyas.document_id': options.documentId,
        'qiyas.attempt': options.attempt,
        ...(options.escalatedFrom === undefined
          ? {}
          : { 'qiyas.escalated_from': options.escalatedFrom }),
      },
    },
    async (span) => {
      try {
        const result = await fn(span);
        return result;
      } catch (error) {
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: error instanceof Error ? error.message : String(error),
        });
        throw error;
      } finally {
        span.end();
      }
    },
  );
}

/**
 * Record the call's outcome on its span.
 *
 * Thinking tokens and finish reason are first-class attributes, not debug
 * noise. Thinking tokens are the dominant cost variable on a short extraction
 * and are invisible in the output; finish reason is the only way to tell a
 * truncation from a parse failure, and a trace that cannot make that
 * distinction cannot explain an empty result.
 */
export function annotateSpan(span: Span, record: CallRecord): void {
  span.setAttributes({
    'gen_ai.usage.input_tokens': record.tokens.promptTokenCount,
    'gen_ai.usage.output_tokens': record.tokens.candidatesTokenCount,
    'qiyas.usage.thinking_tokens': record.tokens.thoughtsTokenCount,
    'qiyas.usage.cached_tokens': record.tokens.cachedContentTokenCount,
    'gen_ai.response.finish_reasons': record.finishReason ?? 'absent',
    'qiyas.outcome': record.outcome,
    'qiyas.cost_usd': record.costUsd,
    'qiyas.model_latency_ms': record.modelLatencyMs,
    'qiyas.after_rate_limit': record.afterRateLimit,
    'qiyas.canary': record.canary ?? 'absent',
  });

  // An outcome that is not `ok` is not an exception — it is an expected
  // condition — but it is still not a success, and a trace that marks it OK
  // makes a dashboard of error rates read as zero.
  if (record.outcome !== 'ok') {
    span.setStatus({ code: SpanStatusCode.ERROR, message: record.outcome });
  }
}
