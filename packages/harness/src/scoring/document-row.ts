import { FIELD_SPEC } from '@qiyas/schema';
import type { DocumentRow } from './eval-result.ts';
import type { DocumentScore } from './score.ts';

/**
 * Flatten a scored document into the row the gate compares.
 *
 * Kept small on purpose: an evidence file carries 200 of these and is
 * committed, so it holds what a paired comparison needs and nothing else.
 */
export function toDocumentRow(score: DocumentScore, costUsd: number): DocumentRow {
  let fabricated = 0;
  let fabricationOpportunities = 0;
  let omitted = 0;
  let presentFields = 0;
  const fieldCorrect: Record<string, boolean> = {};

  for (const outcome of score.outcomes) {
    fieldCorrect[outcome.key] = outcome.score === 1;
    const spec = FIELD_SPEC[outcome.key];
    if (outcome.expected === null) {
      if (spec.hallucinationEligible) fabricationOpportunities += 1;
      if (outcome.verdict === 'fabricated') fabricated += 1;
    } else {
      presentFields += 1;
      if (outcome.verdict === 'omitted') omitted += 1;
    }
  }
  for (const line of score.feeLines) {
    if (line.expectedMinor === null) {
      fabricationOpportunities += 1;
      if (line.verdict === 'fabricated') fabricated += 1;
    } else {
      presentFields += 1;
      if (line.verdict === 'omitted') omitted += 1;
    }
  }

  return {
    documentId: score.documentId,
    weighted: score.weighted,
    fabricated,
    fabricationOpportunities,
    omitted,
    presentFields,
    localisation: score.localisation.accuracy,
    costUsd,
    fieldCorrect,
  };
}
