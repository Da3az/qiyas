import { createFileRoute } from '@tanstack/react-router';
import { Badge, Card, PageHeader, Stat, Table, Td, Th } from '@/components/ui.tsx';
import { percent } from '@/lib/format.ts';

/**
 * The judge page.
 *
 * Its job is to make the antipattern impossible to commit: there is no layout
 * here that shows raw agreement without the chance-corrected statistic, the
 * base rate, the interval and the ceiling beside it.
 */

interface JudgeEvidence {
  judgeProfile: { version: number; modelId: string; promptHash: string; rubricHash: string };
  n: number;
  judgeCostUsd: number;
  unusableVerdicts: string[];
  agreement: {
    n: number;
    rawAgreement: number;
    baseRate: number;
    cohensKappa: { point: number; lower: number; upper: number };
    gwetAC1: { point: number; lower: number; upper: number };
    recommended: 'cohensKappa' | 'gwetAC1';
    recommendationReason: string;
    byStratum: Array<{ stratum: string; n: number; rawAgreement: number; gwetAC1: number }>;
  } | null;
  ceiling: {
    n: number;
    rawAgreement: number;
    gwetAC1: { point: number };
    gapDays: number | null;
  } | null;
}

/**
 * Loaded lazily: the judge evidence file only exists once the judge has run
 * and a human has labelled a worksheet, and a missing file is a state the page
 * has to render rather than crash on.
 */
const modules = import.meta.glob<{ default: JudgeEvidence }>('@evidence/judge.json', {
  eager: true,
});
const evidence: JudgeEvidence | null = Object.values(modules)[0]?.default ?? null;

function JudgePage() {
  return (
    <>
      <PageHeader
        title="Judge"
        lede={
          <>
            A second model scoring free-text narration, and the measurement of whether it can be
            trusted to. <strong>Raw percent agreement alone is the known antipattern</strong>: a
            judge that passes everything matches a human who passes 80 of 100, which is 80% raw
            agreement and a chance-corrected agreement of exactly zero.
          </>
        }
      />

      {evidence === null || evidence.agreement === null ? (
        <Card title="Not validated yet">
          <div className="space-y-3 text-sm leading-relaxed text-muted">
            <p>
              Validating the judge needs a human to label a worksheet, and then to re-label a subset
              after a gap for the ceiling. Both are listed in the repository README under
              &ldquo;What is not run yet&rdquo;.
            </p>
            <p className="text-ink">
              Until that is done this page shows nothing rather than showing raw agreement on its
              own — which would be precisely the line this project exists not to publish.
            </p>
          </div>
        </Card>
      ) : (
        <>
          <Card title="Agreement with the human annotator" className="mb-6">
            <div className="grid gap-5 md:grid-cols-4">
              <Stat
                label="base rate"
                value={percent(evidence.agreement.baseRate)}
                intervalOmitted="the annotator's own pass share, not an estimate of one"
                note="share the human passed"
              />
              <Stat
                label="raw agreement"
                value={percent(evidence.agreement.rawAgreement)}
                intervalOmitted="shown only beside the chance-corrected figures"
              />
              <Stat
                label="Cohen's κ"
                value={evidence.agreement.cohensKappa.point.toFixed(3)}
                interval={`[${evidence.agreement.cohensKappa.lower.toFixed(2)}, ${evidence.agreement.cohensKappa.upper.toFixed(2)}]`}
              />
              <Stat
                label="Gwet's AC1"
                value={evidence.agreement.gwetAC1.point.toFixed(3)}
                interval={`[${evidence.agreement.gwetAC1.lower.toFixed(2)}, ${evidence.agreement.gwetAC1.upper.toFixed(2)}]`}
              />
            </div>
            <p className="mt-4 text-xs leading-relaxed text-muted">
              Headline statistic: <Badge tone="good">{evidence.agreement.recommended}</Badge> —{' '}
              {evidence.agreement.recommendationReason}. n = {evidence.agreement.n}, which is the
              free-text subset only; the purpose-code half is a closed token scored by exact match
              and sending it to a judge would inflate agreement with items no judge could get wrong.
            </p>
          </Card>

          <Card title="The intra-rater ceiling" className="mb-6">
            {evidence.ceiling === null ? (
              <p className="text-sm text-muted">
                No ceiling yet. Without it there is no way to distinguish &ldquo;the judge is
                wrong&rdquo; from &ldquo;the task is ambiguous&rdquo;, and the agreement figure
                above invites the wrong one to be assumed.
              </p>
            ) : (
              <>
                <div className="grid gap-5 md:grid-cols-3">
                  <Stat
                    label="annotator against themselves"
                    value={evidence.ceiling.gwetAC1.point.toFixed(3)}
                    intervalOmitted="the ceiling is a single re-labelled subset"
                    note={`AC1 over ${evidence.ceiling.n} items`}
                  />
                  <Stat
                    label="gap between passes"
                    value={
                      evidence.ceiling.gapDays === null
                        ? 'unrecorded'
                        : `${evidence.ceiling.gapDays} days`
                    }
                    tone={
                      evidence.ceiling.gapDays !== null && evidence.ceiling.gapDays < 7
                        ? 'warn'
                        : 'neutral'
                    }
                    intervalOmitted="a recorded duration"
                    note="a same-day relabel measures memory, not ambiguity"
                  />
                  <Stat
                    label="judge against ceiling"
                    value={
                      (evidence.agreement.recommended === 'gwetAC1'
                        ? evidence.agreement.gwetAC1.point
                        : evidence.agreement.cohensKappa.point
                      ).toFixed(3) + ` / ${evidence.ceiling.gwetAC1.point.toFixed(3)}`
                    }
                    intervalOmitted="two point estimates side by side; each interval is above"
                  />
                </div>
                <p className="mt-4 text-xs leading-relaxed text-muted">
                  A judge at 0.72 against a ceiling of 0.75 is doing about as well as the task
                  allows. The same 0.72 against a ceiling of 0.95 is a judge with a real problem.
                  The bare number cannot tell those apart.
                </p>
              </>
            )}
          </Card>

          <Card
            title="Disaggregated"
            description="Pooled agreement hides disagreement that concentrates on a subset."
            className="mb-6"
          >
            <Table>
              <thead>
                <tr>
                  <Th>stratum</Th>
                  <Th align="end">n</Th>
                  <Th align="end">raw agreement</Th>
                  <Th align="end">AC1</Th>
                </tr>
              </thead>
              <tbody>
                {evidence.agreement.byStratum.map((s) => (
                  <tr key={s.stratum}>
                    <Td>{s.stratum}</Td>
                    <Td align="end">{s.n}</Td>
                    <Td align="end">{percent(s.rawAgreement)}</Td>
                    <Td align="end">{s.gwetAC1.toFixed(3)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        </>
      )}

      <Card title="Scope and versioning">
        <div className="space-y-3 text-sm leading-relaxed text-muted">
          <p>
            <strong className="text-ink">The holdout gets no judge column.</strong> Narration is
            exactly where privacy-sensitive content lives on a real document, so the judge runs on
            synthetic documents only. The synthetic narration is ours and carries nothing.
          </p>
          <p>
            <strong className="text-ink">Changing the judge changes the ruler.</strong> Its model,
            prompt and rubric are versioned together and hashed into every result, and agreement is
            recomputed whenever any of them moves. An agreement figure measured under one rubric
            does not transfer to another.
          </p>
          {evidence === null ? null : (
            <p className="text-xs">
              judge v{evidence.judgeProfile.version} · model {evidence.judgeProfile.modelId} ·
              prompt {evidence.judgeProfile.promptHash.slice(0, 12)} · rubric{' '}
              {evidence.judgeProfile.rubricHash.slice(0, 12)} · judge cost $
              {evidence.judgeCostUsd.toFixed(4)}, counted in the published total
              {evidence.unusableVerdicts.length > 0
                ? ` · ${evidence.unusableVerdicts.length} unusable answers, reported rather than folded into fail`
                : ''}
            </p>
          )}
        </div>
      </Card>
    </>
  );
}

export const Route = createFileRoute('/judge')({ component: JudgePage });
