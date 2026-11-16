import { runChecks, verdict, type ExtractionOutput, type ModelId } from '@qiyas/schema';
import type { ProviderClient } from '../provider/client.ts';
import { ProviderError } from '../provider/errors.ts';
import type { CallRecord } from '../run-record.ts';
import { PROVIDER_PROFILE } from '@qiyas/schema';
import type { ExtractorVersion } from '../versions/index.ts';
import { toVerifiable } from './verifiable.ts';

/**
 * One document, one version.
 *
 * Returns whatever happened, including nothing: a failed extraction is a
 * recorded outcome, not a thrown exception, because a sweep that aborts on the
 * first refusal measures nothing.
 */

export interface ExtractionAttempt {
  output: ExtractionOutput | null;
  calls: CallRecord[];
  /** Set when the cheap model's answer was rejected and the strong one ran. */
  escalated: boolean;
  escalationReasons: readonly string[];
  /** Independent verification checks that passed on the answer finally used. */
  independentPassed: number;
  independentApplicable: number;
}

export interface ExtractInput {
  documentId: string;
  repeat: number;
  image: { data: Buffer; mimeType: string };
  version: ExtractorVersion;
  client: ProviderClient;
}

export async function extractDocument(input: ExtractInput): Promise<ExtractionAttempt> {
  const { version } = input;
  const calls: CallRecord[] = [];

  const first = version.models[0];
  if (first === undefined) throw new Error(`version ${version.id} declares no model`);

  const primary = await callOnce(input, first, calls);

  if (!version.routes || primary.output === null) {
    const checks = primary.output === null ? null : verifyOutput(primary.output, version);
    return {
      output: primary.output,
      calls,
      escalated: false,
      escalationReasons: checks?.escalationReasons ?? [],
      independentPassed: checks?.independentPassed ?? 0,
      independentApplicable: checks?.independentApplicable ?? 0,
    };
  }

  // Routing. The trigger is the model-free verification checks, not the
  // model's own confidence: routing on self-reported confidence routes on the
  // same machinery that produced the error, while routing on a failed checksum
  // routes on arithmetic.
  const checks = verifyOutput(primary.output, version);
  if (!checks.escalate) {
    return {
      output: primary.output,
      calls,
      escalated: false,
      escalationReasons: [],
      independentPassed: checks.independentPassed,
      independentApplicable: checks.independentApplicable,
    };
  }

  const strong = version.models[1];
  if (strong === undefined) throw new Error(`version ${version.id} routes but declares one model`);

  const escalatedCall = await callOnce(input, strong, calls, {
    escalatedFrom: first,
    escalationReasons: checks.escalationReasons,
  });

  // The escalated answer is used even if it is worse. Picking whichever of the
  // two answers verifies better would be choosing with information production
  // does not have, and would make the accuracy column describe an oracle.
  const finalOutput = escalatedCall.output ?? primary.output;
  const finalChecks = verifyOutput(finalOutput, version);

  return {
    output: finalOutput,
    calls,
    escalated: true,
    escalationReasons: checks.escalationReasons,
    independentPassed: finalChecks.independentPassed,
    independentApplicable: finalChecks.independentApplicable,
  };
}

function verifyOutput(output: ExtractionOutput, version: ExtractorVersion) {
  return verdict(runChecks(toVerifiable(output, version.normaliser)));
}

interface CallExtras {
  escalatedFrom?: ModelId;
  escalationReasons?: readonly string[];
}

async function callOnce(
  input: ExtractInput,
  modelId: ModelId,
  calls: CallRecord[],
  extras: CallExtras = {},
): Promise<{ output: ExtractionOutput | null }> {
  const { version, documentId, repeat } = input;
  const startedAt = performance.now();

  const base = {
    documentId,
    repeat,
    modelId,
    thinkingLevel: PROVIDER_PROFILE.thinkingLevel,
    mediaResolution: PROVIDER_PROFILE.mediaResolution,
    seed: PROVIDER_PROFILE.seed,
    promptHash: version.promptHash,
    schemaHash: version.schemaHash,
    ...extras,
  };

  try {
    const response = await input.client.generate({
      modelId,
      prompt: version.prompt,
      image: input.image,
      schema: version.schema,
      schemaHash: version.schemaHash,
    });

    // A non-ok outcome still produced tokens, and those tokens were billed.
    // Recording the call regardless is what keeps the cost column honest.
    if (response.text === null) {
      calls.push({
        ...base,
        attempt: response.attempt,
        tokens: response.tokens,
        costUsd: response.costUsd,
        finishReason: response.finishReason,
        outcome: response.outcome,
        modelLatencyMs: response.modelLatencyMs,
        wallClockMs: performance.now() - startedAt,
        afterRateLimit: response.afterRateLimit,
        canary: null,
      });
      return { output: null };
    }

    const parsed = version.parse(response.text);
    calls.push({
      ...base,
      attempt: response.attempt,
      tokens: response.tokens,
      costUsd: response.costUsd,
      finishReason: response.finishReason,
      // A response that arrived cleanly but could not be parsed is a parse
      // failure — distinct from a truncation, which never had output to parse.
      outcome: parsed.ok ? response.outcome : 'parse_failure',
      modelLatencyMs: response.modelLatencyMs,
      wallClockMs: performance.now() - startedAt,
      afterRateLimit: response.afterRateLimit,
      canary: parsed.ok ? parsed.canary : null,
      ...(parsed.ok ? {} : { error: `${parsed.reason}: ${parsed.detail}` }),
    });
    return { output: parsed.ok ? parsed.output : null };
  } catch (thrown) {
    const error = thrown instanceof ProviderError ? thrown : null;
    calls.push({
      ...base,
      attempt: 1,
      tokens: {
        promptTokenCount: 0,
        candidatesTokenCount: 0,
        thoughtsTokenCount: 0,
        cachedContentTokenCount: 0,
        toolUsePromptTokenCount: 0,
        totalTokenCount: 0,
      },
      costUsd: 0,
      finishReason: undefined,
      outcome: error?.outcome ?? 'other',
      modelLatencyMs: performance.now() - startedAt,
      wallClockMs: performance.now() - startedAt,
      afterRateLimit: error?.outcome === 'rate_limited',
      canary: null,
      error: thrown instanceof Error ? thrown.message : String(thrown),
    });
    return { output: null };
  }
}
