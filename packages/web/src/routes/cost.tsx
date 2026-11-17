import { createFileRoute } from '@tanstack/react-router';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Card, PageHeader, Pending, Stat, Table, Td, Th } from '@/components/ui.tsx';
import { VERSION_ROWS, rowsWithEvidence } from '@/lib/evidence.ts';
import { cost, integer, percent } from '@/lib/format.ts';

/**
 * Cost, the escalation breakeven, and the caching result.
 *
 * The breakeven is the number that decides whether routing is worth doing at
 * all, and publishing an escalation rate without it is an unfalsifiable claim.
 */

/**
 * Routing costs `c + r·s` because an escalated document pays for both calls.
 * That beats always using the strong model exactly when `r < (s − c)/s`.
 */
function breakeven(cheapUsd: number, strongUsd: number): number {
  if (strongUsd <= 0) return 0;
  return (strongUsd - cheapUsd) / strongUsd;
}

function CostPage() {
  const measured = rowsWithEvidence();
  const strong = measured.find((r) => r.id === 'v2')?.evidence ?? null;
  const routed = measured.find((r) => r.id === 'v3')?.evidence ?? null;

  const tokenData = measured
    .filter((row) => (row.evidence?.cost.inputTokens ?? 0) > 0)
    .map((row) => ({
      name: row.id,
      input: row.evidence?.cost.inputTokens ?? 0,
      cached: row.evidence?.cost.cachedTokens ?? 0,
      output: row.evidence?.cost.outputTokens ?? 0,
      thinking: row.evidence?.cost.thinkingTokens ?? 0,
    }));

  return (
    <>
      <PageHeader
        title="Cost"
        lede={
          <>
            Computed from recorded tokens, never estimated. Two accounting details each change the
            number: <code>promptTokenCount</code> already includes cached tokens, so billable
            uncached input subtracts rather than adds them; and thinking tokens are additive to
            output tokens rather than contained in them, and bill at the output rate.
          </>
        }
      />

      <Card title="Cost per document" className="mb-6">
        <Table>
          <thead>
            <tr>
              <Th>version</Th>
              <Th align="end">total</Th>
              <Th align="end">per document</Th>
              <Th align="end">input tokens</Th>
              <Th align="end">thinking tokens</Th>
            </tr>
          </thead>
          <tbody>
            {VERSION_ROWS.map((row) => (
              <tr key={row.id}>
                <Td className="font-medium">{row.label}</Td>
                <Td align="end">
                  {row.evidence === null ? <Pending what="—" /> : cost(row.evidence.cost.totalUsd)}
                </Td>
                <Td align="end">
                  {row.evidence === null ? (
                    <Pending what="—" />
                  ) : (
                    cost(row.evidence.cost.perDocumentUsd)
                  )}
                </Td>
                <Td align="end">
                  {row.evidence === null ? (
                    <Pending what="—" />
                  ) : (
                    integer(row.evidence.cost.inputTokens)
                  )}
                </Td>
                <Td align="end">
                  {row.evidence === null ? (
                    <Pending what="—" />
                  ) : (
                    integer(row.evidence.cost.thinkingTokens)
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>

      <Card
        title="Escalation against its breakeven"
        description="Above the breakeven rate, routing costs more than always using the strong model."
        className="mb-6"
      >
        {routed === null || strong === null ? (
          <p className="text-sm text-muted">
            Needs both the v2 and v3 rows. Until both are run there is no breakeven to compute, and
            quoting an escalation rate without one would be a claim nobody could check.
          </p>
        ) : (
          <div className="grid gap-5 md:grid-cols-3">
            <Stat
              label="strong-model cost per document"
              value={cost(strong.cost.perDocumentUsd)}
              intervalOmitted="a mean of exact billed amounts"
            />
            <Stat
              label="routed cost per document"
              value={cost(routed.cost.perDocumentUsd)}
              intervalOmitted="a mean of exact billed amounts"
            />
            <Stat
              label="breakeven escalation rate"
              value={percent(breakeven(routed.cost.perDocumentUsd, strong.cost.perDocumentUsd))}
              intervalOmitted="derived from published prices, not measured"
              note="above this, routing costs more than not routing"
            />
          </div>
        )}
      </Card>

      {tokenData.length === 0 ? null : (
        <Card
          title="Token breakdown"
          description="Thinking tokens bill at the output rate and are invisible in the answer."
          className="mb-6"
        >
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={tokenData} margin={{ top: 10, right: 20, bottom: 20, left: 10 }}>
                <CartesianGrid stroke="var(--color-line)" strokeDasharray="3 3" />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: 'var(--color-muted)' }} />
                <YAxis tick={{ fontSize: 11, fill: 'var(--color-muted)' }} />
                <ChartTooltip contentStyle={{ fontSize: 12, borderRadius: 8 }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="input" stackId="t" fill="var(--color-accent)" />
                <Bar dataKey="cached" stackId="t" fill="var(--color-good)" />
                <Bar dataKey="output" stackId="t" fill="var(--color-warn)" />
                <Bar dataKey="thinking" stackId="t" fill="var(--color-bad)" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}

      <Card title="Caching: what it is actually worth here">
        <div className="space-y-3 text-sm leading-relaxed text-muted">
          <p>
            This section exists to publish a result whichever way it comes out, including a negative
            one. Five things were established before any measurement — four from the
            provider&rsquo;s own documentation, and one from the shape of this request:
          </p>
          <ul className="list-disc space-y-1.5 ps-5">
            <li>
              <strong className="text-ink">
                Explicit caching is not available on the pinned strong model at all.
              </strong>{' '}
              The provider states that Gemini 4 models support implicit caching only, so the
              explicit-cache path cannot be used for the version the table leads with.
            </li>
            <li>
              <strong className="text-ink">
                The implicit cache has a minimum prefix of 4,096 tokens
              </strong>{' '}
              on that model family, and the request succeeds silently whether or not it clears the
              floor.
            </li>
            <li>
              <strong className="text-ink">
                The shared prefix across documents is zero tokens either way.
              </strong>{' '}
              The request sends the page image first and the prompt text second, which is the
              provider&rsquo;s own guidance for a single image with text. So the first token of
              every request differs and no prefix cache can engage, however long the prompt grows.
              Moving the prompt first — or into a system instruction — would create a cacheable
              prefix and would change what is being measured in the same step as what is being
              optimised.
            </li>
            <li>
              <strong className="text-ink">The response schema cannot be cached.</strong> The
              explicit cache accepts system instructions, contents and tools — not a response schema
              — so the schema is re-sent and billed on every call regardless.
            </li>
            <li>
              <strong className="text-ink">Explicit cache storage bills by wall clock</strong>, per
              million tokens per hour, for the declared TTL whether or not anything reads it. At low
              traffic that is a standing charge against a saving that may never arrive.
            </li>
          </ul>
          <p>
            Padding the prefix with few-shot content to clear the 4,096-token floor would be cost
            theatre unless it bought a <em>separately measured</em> accuracy gain — and that would
            be its own intervention row, not a cost optimisation.
          </p>
          <p className="text-ink">
            The measured cached-token counts for each run are in the token breakdown above. A column
            of zeros is the result, not a missing measurement.
          </p>
        </div>
      </Card>
    </>
  );
}

export const Route = createFileRoute('/cost')({ component: CostPage });
