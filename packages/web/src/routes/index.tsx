import { createFileRoute } from '@tanstack/react-router';
import {
  CartesianGrid,
  ErrorBar,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Badge, Card, Hint, PageHeader, Pending, Stat, Table, Td, Th } from '@/components/ui.tsx';
import { BASELINE, VERSION_ROWS, rowsWithEvidence } from '@/lib/evidence.ts';
import { cost, integer, percent, shortHash, withInterval } from '@/lib/format.ts';

/**
 * The version table, with intervals, and the majority-class baseline drawn as
 * a floor line.
 *
 * The floor line is the point of the chart. An accuracy figure read without it
 * invites the assumption that the floor is zero, and on this corpus it is ten
 * points — because the currency is usually SAR, the fee menu is short, and a
 * sometimes-absent field's modal answer is "absent".
 */

function Dashboard() {
  const measured = rowsWithEvidence();
  const floor = BASELINE?.metrics.fieldAccuracy ?? 0;

  const chartData = measured.map((row) => ({
    name: row.id,
    accuracy: (row.evidence?.metrics.fieldAccuracy ?? 0) * 100,
    error: row.evidence?.interval.halfWidthPoints ?? 0,
    index: measured.indexOf(row),
  }));

  return (
    <>
      <PageHeader
        title="Eval dashboard"
        lede={
          <>
            One row per version, <strong>one intervention per row</strong>. Every accuracy figure
            carries a 95% interval from a cluster bootstrap over documents, because the document is
            the independent unit — not the field, and not the repeat.
          </>
        }
      />

      <Card
        title="Versions"
        description="A row with no evidence file is shown as pending rather than omitted."
        className="mb-6"
      >
        <Table>
          <thead>
            <tr>
              <Th>version</Th>
              <Th>intervention</Th>
              <Th align="end">field accuracy</Th>
              <Th align="end">hallucination</Th>
              <Th align="end">omission</Th>
              <Th align="end">localisation</Th>
              <Th align="end">p95</Th>
              <Th align="end">cost/doc</Th>
            </tr>
          </thead>
          <tbody>
            {VERSION_ROWS.map((row) => {
              const e = row.evidence;
              return (
                <tr key={row.id}>
                  <Td className="font-medium">{row.label}</Td>
                  <Td className="max-w-xs text-xs text-muted">{row.intervention}</Td>
                  <Td align="end">
                    {e === null ? (
                      <Pending />
                    ) : (
                      withInterval(e.metrics.fieldAccuracy, e.interval.halfWidthPoints)
                    )}
                  </Td>
                  <Td align="end">
                    {e === null ? <Pending what="—" /> : percent(e.metrics.hallucinationRate)}
                  </Td>
                  <Td align="end">
                    {e === null ? <Pending what="—" /> : percent(e.metrics.omissionRate)}
                  </Td>
                  <Td align="end">
                    {e === null ? <Pending what="—" /> : percent(e.metrics.localisationAccuracy)}
                  </Td>
                  <Td align="end">
                    {e === null || e.latency.modelMs.n === 0 ? (
                      <Pending what="—" />
                    ) : (
                      `${integer(e.latency.modelMs.p95)} ms`
                    )}
                  </Td>
                  <Td align="end">
                    {e === null ? <Pending what="—" /> : cost(e.cost.perDocumentUsd)}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>

        <p className="mt-3 text-xs leading-relaxed text-muted">
          Latency is published at a recorded concurrency level and excludes requests retried after a
          rate-limit response, because a retried call carries our own backoff rather than the
          model&rsquo;s latency. Cost is computed from recorded tokens, never estimated, with
          thinking tokens billed as output.
        </p>
      </Card>

      {measured.length === 0 ? null : (
        <Card
          title="Accuracy against the free-points floor"
          description="Error bars are 95% cluster-bootstrap intervals. The dashed line is the majority-class baseline."
          className="mb-6"
        >
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 10, right: 20, bottom: 20, left: 10 }}>
                <CartesianGrid stroke="var(--color-line)" strokeDasharray="3 3" />
                <XAxis
                  dataKey="name"
                  type="category"
                  tick={{ fontSize: 11, fill: 'var(--color-muted)' }}
                />
                <YAxis
                  domain={[0, 100]}
                  tick={{ fontSize: 11, fill: 'var(--color-muted)' }}
                  label={{ value: '%', position: 'insideLeft', fontSize: 11 }}
                />
                <ChartTooltip
                  formatter={(value) =>
                    typeof value === 'number' ? `${value.toFixed(1)}%` : String(value)
                  }
                  contentStyle={{ fontSize: 12, borderRadius: 8 }}
                />
                <ReferenceLine
                  y={floor * 100}
                  stroke="var(--color-warn)"
                  strokeDasharray="6 4"
                  label={{
                    value: `majority-class floor ${percent(floor)}`,
                    fontSize: 11,
                    fill: 'var(--color-warn)',
                    position: 'insideTopRight',
                  }}
                />
                <Scatter data={chartData} fill="var(--color-accent)">
                  <ErrorBar dataKey="error" width={6} stroke="var(--color-accent)" />
                </Scatter>
              </ScatterChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}

      {measured.map((row) => {
        const e = row.evidence;
        if (e === null) return null;
        return (
          <Card key={row.id} title={row.label} className="mb-6">
            <div className="grid grid-cols-2 gap-5 md:grid-cols-4">
              <Stat
                label="field accuracy"
                value={percent(e.metrics.fieldAccuracy)}
                interval={`±${e.interval.halfWidthPoints.toFixed(1)} points`}
                note="weighted, document-level"
              />
              <Stat
                label="unweighted"
                value={percent(e.metrics.unweightedFieldAccuracy)}
                intervalOmitted="only the weighted figure is bootstrapped"
                note="every field worth 1"
              />
              <Stat
                label="micro"
                value={percent(e.metrics.microFieldAccuracy)}
                interval={`±${e.naiveInterval.halfWidthPoints.toFixed(1)} points, naive binomial`}
                note="all comparisons pooled"
              />
              <Stat
                label="plausible substitutions"
                value={percent(e.metrics.plausibleSubstitutionRate)}
                tone={e.metrics.plausibleSubstitutionRate > 0.05 ? 'warn' : 'neutral'}
                intervalOmitted="a rate over field comparisons, not bootstrapped"
                note="wrong, but reads clean"
              />
            </div>

            <div className="mt-5 rounded-lg bg-line/30 p-3 text-xs leading-relaxed text-muted">
              <Hint label="Why the interval is this wide">
                The independent unit is the document. Fields within a document are strongly
                correlated — one bad scan fails all of them — so treating N × documents × fields as
                independent gives a wildly optimistic figure.
              </Hint>{' '}
              The cluster bootstrap gives ±{e.interval.halfWidthPoints.toFixed(1)} points; the naive
              binomial over every field comparison would give ±
              {e.naiveInterval.halfWidthPoints.toFixed(1)}. The direction of that gap depends on the
              data — what matters is that the naive figure is not an interval for this estimator,
              since it shrinks by the square root of the fields-per-document for free.
            </div>

            <div className="mt-5 grid gap-5 md:grid-cols-2">
              <div>
                <h3 className="mb-2 text-xs font-medium text-muted">by language</h3>
                <SliceTable slices={e.slices['language'] ?? []} />
              </div>
              <div>
                <h3 className="mb-2 text-xs font-medium text-muted">by difficulty</h3>
                <SliceTable slices={e.slices['difficulty'] ?? []} />
              </div>
            </div>

            <p className="mt-4 text-xs text-muted">
              corpus {shortHash(e.provenance.corpusHash)} · profile{' '}
              {shortHash(e.provenance.profileHash)} · n={e.provenance.n} · repeats=
              {e.provenance.repeats} · concurrency={e.provenance.concurrency} · prices as of{' '}
              {e.provenance.priceAsOf}
            </p>
          </Card>
        );
      })}
    </>
  );
}

function SliceTable({
  slices,
}: {
  slices: Array<{
    value: string;
    n: number;
    metrics: Record<string, number>;
    interval: { halfWidthPoints: number };
    underpowered: boolean;
  }>;
}) {
  return (
    <Table>
      <thead>
        <tr>
          <Th>slice</Th>
          <Th align="end">n</Th>
          <Th align="end">accuracy</Th>
          <Th />
        </tr>
      </thead>
      <tbody>
        {slices.map((slice) => (
          <tr key={slice.value}>
            <Td>{slice.value}</Td>
            <Td align="end">{slice.n}</Td>
            <Td align="end">
              {withInterval(slice.metrics['fieldAccuracy'] ?? 0, slice.interval.halfWidthPoints)}
            </Td>
            <Td>{slice.underpowered ? <Badge tone="warn">underpowered</Badge> : null}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export const Route = createFileRoute('/')({ component: Dashboard });
