import { createFileRoute, getRouteApi } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import * as z from 'zod';
import { Badge, Card, PageHeader, Stat, Table, Td, Th } from '@/components/ui.tsx';
import { trpc } from '@/lib/trpc.ts';
import { cost, integer, milliseconds, shortHash } from '@/lib/format.ts';

/**
 * Run detail: the whole per-call record set for one job.
 *
 * Everything on this page exists because a cost or an empty answer cannot be
 * explained without it. Thinking tokens are the dominant cost variable on a
 * short extraction and are invisible in the output. Finish reason is the only
 * thing that separates a truncation from a parse failure. The prompt and
 * schema hashes are what make a figure reconstructable rather than merely
 * reported.
 */

const route = getRouteApi('/runs');

/**
 * Validated rather than read raw, so a hand-edited URL cannot put an arbitrary
 * string into a query key.
 *
 * It is parsed again inside the component rather than read off the route's
 * inferred type: the generated route tree types this file and this file types
 * the route, so reading the search type back out is circular and degrades to
 * an untyped value without any compiler complaint. Re-parsing costs nothing
 * and checks the shape instead of asserting it.
 */
const searchSchema = z.object({ job: z.string().optional() });

const OUTCOME_TONE: Record<string, 'neutral' | 'good' | 'warn' | 'bad'> = {
  ok: 'good',
  empty: 'bad',
  truncated: 'warn',
  parse_failure: 'warn',
  refused: 'bad',
  language_refusal: 'bad',
  rate_limited: 'warn',
  timeout: 'warn',
};

function RunDetail() {
  const { job: jobId } = searchSchema.parse(route.useSearch() as unknown);

  const result = useQuery({
    queryKey: ['result', jobId],
    enabled: jobId !== undefined && jobId !== '',
    queryFn: async () => (jobId === undefined ? null : trpc.getResult.query({ jobId })),
  });

  const data = result.data;

  return (
    <>
      <PageHeader
        title="Run detail"
        lede="The per-call record set for one job, including every retry and every escalation — because they were billed, and the cost column has to see them."
      />

      {jobId === undefined || jobId === '' ? (
        <Card title="No job selected">
          <p className="text-sm text-muted">
            Open a job from the playground, or append <code>?job=&lt;uuid&gt;</code> to the URL.
          </p>
        </Card>
      ) : result.isError ? (
        <Card title="Could not load the job">
          <p className="text-sm text-muted">
            {result.error.message}. The service needs to be running.
          </p>
        </Card>
      ) : data === null || data === undefined ? (
        <Card title="Loading">
          <p className="text-sm text-muted">…</p>
        </Card>
      ) : (
        <>
          <Card className="mb-6">
            <div className="grid gap-5 md:grid-cols-4">
              <Stat label="status" value={data.job.status} intervalOmitted="a job's state" />
              <Stat label="version" value={data.job.version} intervalOmitted="an identifier" />
              <Stat
                label="total cost"
                value={cost(data.extraction?.costUsd ?? 0)}
                intervalOmitted="the exact billed amount for this job"
                note={`${data.calls.length} call(s)`}
              />
              <Stat
                label="independent checks"
                value={
                  data.extraction === null
                    ? '—'
                    : `${data.extraction.independentChecksPassed}/${data.extraction.independentChecksApplicable}`
                }
                intervalOmitted="a count for this document"
                note="pairwise variable-disjoint"
              />
            </div>
          </Card>

          <Card title="Calls">
            <Table>
              <thead>
                <tr>
                  <Th align="end">#</Th>
                  <Th>model</Th>
                  <Th>outcome</Th>
                  <Th>finish</Th>
                  <Th align="end">input</Th>
                  <Th align="end">cached</Th>
                  <Th align="end">output</Th>
                  <Th align="end">thinking</Th>
                  <Th align="end">cost</Th>
                  <Th align="end">model latency</Th>
                  <Th>canary</Th>
                </tr>
              </thead>
              <tbody>
                {data.calls.map((call) => (
                  <tr key={call.id}>
                    <Td align="end">{call.attempt}</Td>
                    <Td className="text-xs">{call.modelId}</Td>
                    <Td>
                      <Badge tone={OUTCOME_TONE[call.outcome] ?? 'neutral'}>{call.outcome}</Badge>
                    </Td>
                    <Td className="text-xs text-muted">{call.finishReason ?? 'absent'}</Td>
                    <Td align="end">{integer(call.inputTokens)}</Td>
                    <Td align="end">{integer(call.cachedTokens)}</Td>
                    <Td align="end">{integer(call.outputTokens)}</Td>
                    <Td align="end">{integer(call.thinkingTokens)}</Td>
                    <Td align="end">{cost(call.costUsd)}</Td>
                    <Td align="end">
                      {milliseconds(call.modelLatencyMs)}
                      {call.afterRateLimit ? (
                        <span className="ms-1 text-xs text-warn">(retried)</span>
                      ) : null}
                    </Td>
                    <Td className="text-xs">
                      {call.schemaHash === null ? (
                        <span className="text-muted">no schema</span>
                      ) : call.canary === null ? (
                        <Badge tone="bad">absent</Badge>
                      ) : (
                        <Badge tone="good">present</Badge>
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>

            <div className="mt-4 space-y-2 text-xs leading-relaxed text-muted">
              <p>
                <strong className="text-ink">Thinking tokens bill at the output rate</strong> and
                are additive to output tokens rather than contained in them, so a call with a small
                answer can still be the expensive one.
              </p>
              <p>
                <strong className="text-ink">A truncation is not a parse failure.</strong> The
                output ceiling is shared between thinking and output, so hitting it mid-reasoning
                returns empty output that reads exactly like unparseable JSON. They are separate
                outcomes here on purpose.
              </p>
              <p>
                <strong className="text-ink">
                  An absent canary means the grammar did not run.
                </strong>{' '}
                Unsupported schema keywords are silently stripped rather than rejected, so a 200 is
                not evidence that constrained decoding applied.
              </p>
              {data.calls[0] === undefined ? null : (
                <p>
                  prompt {shortHash(data.calls[0].promptHash)} · schema{' '}
                  {data.calls[0].schemaHash === null ? 'none' : shortHash(data.calls[0].schemaHash)}{' '}
                  · thinking {data.calls[0].thinkingLevel} · media {data.calls[0].mediaResolution} ·
                  seed {data.calls[0].seed} (recorded, not a reproducibility guarantee — the
                  provider calls its seed best-effort)
                </p>
              )}
            </div>
          </Card>
        </>
      )}
    </>
  );
}

export const Route = createFileRoute('/runs')({
  validateSearch: searchSchema,
  component: RunDetail,
});
