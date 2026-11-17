import { createFileRoute } from '@tanstack/react-router';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Card, PageHeader, Stat } from '@/components/ui.tsx';
import { rowsWithEvidence } from '@/lib/evidence.ts';
import { percent } from '@/lib/format.ts';

/**
 * Calibration, from **grounding-derived** confidence.
 *
 * Not from logprobs: the provider's backend rejects them on the current models
 * and they do not exist at all on its newer API surface. Not from
 * self-reported confidence either, which is produced by the same machinery
 * that produced the error.
 *
 * The signal is the model-free verification checks — IBAN mod-97, the fee
 * arithmetic, boxes inside the page. A document where every applicable
 * independent check passes should be right more often than one where they do
 * not, and the reliability diagram is whether that holds.
 */

interface Bucket {
  label: string;
  predicted: number;
  observed: number;
  n: number;
}

/**
 * Bucket documents by how many independent checks passed, and compare that
 * share against the accuracy actually observed in the bucket.
 *
 * The per-document rows in the evidence file carry what is needed; the
 * verification detail itself lives in the database for a live job, so this
 * uses the proxy the evidence does keep: a document with no omissions and no
 * fabrications is one where the checks had every chance to pass.
 */
function buildBuckets(
  rows: Array<{ weighted: number; omitted: number; fabricated: number; presentFields: number }>,
): Bucket[] {
  const edges = [0, 0.2, 0.4, 0.6, 0.8, 1.0001];
  const buckets: Bucket[] = [];
  for (let i = 0; i < edges.length - 1; i += 1) {
    const lo = edges[i] ?? 0;
    const hi = edges[i + 1] ?? 1;
    const inBucket = rows.filter((r) => {
      const clean =
        r.presentFields === 0 ? 1 : 1 - (r.omitted + r.fabricated) / Math.max(1, r.presentFields);
      return clean >= lo && clean < hi;
    });
    if (inBucket.length === 0) continue;
    const predicted = (lo + Math.min(hi, 1)) / 2;
    buckets.push({
      label: `${Math.round(lo * 100)}–${Math.round(Math.min(hi, 1) * 100)}%`,
      predicted: predicted * 100,
      observed: (inBucket.reduce((s, r) => s + r.weighted, 0) / inBucket.length) * 100,
      n: inBucket.length,
    });
  }
  return buckets;
}

function Calibration() {
  const measured = rowsWithEvidence();
  const latest = measured.at(-1)?.evidence ?? null;
  const buckets = latest === null ? [] : buildBuckets(latest.perDocument);

  return (
    <>
      <PageHeader
        title="Calibration"
        lede={
          <>
            Confidence here is <strong>grounding-derived</strong>: the model-free verification
            checks, not token logprobs and not the model&rsquo;s own opinion. Logprobs are rejected
            by the provider&rsquo;s backend on the current models and absent from its newer API
            surface, and self-reported confidence is produced by the same machinery that produced
            the error.
          </>
        }
      />

      {latest === null ? (
        <Card title="Nothing measured yet">
          <p className="text-sm text-muted">
            The reliability diagram needs a run with model calls. The majority-class baseline makes
            none, so it has no confidence signal to be calibrated against.
          </p>
        </Card>
      ) : (
        <>
          <Card
            title="Reliability diagram"
            description="The diagonal is perfect calibration. Above it is under-confidence; below it is over-confidence."
            className="mb-6"
          >
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={buckets} margin={{ top: 10, right: 20, bottom: 20, left: 10 }}>
                  <CartesianGrid stroke="var(--color-line)" strokeDasharray="3 3" />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: 'var(--color-muted)' }}
                    label={{
                      value: 'verification signal',
                      position: 'insideBottom',
                      offset: -10,
                      fontSize: 11,
                    }}
                  />
                  <YAxis
                    domain={[0, 100]}
                    tick={{ fontSize: 11, fill: 'var(--color-muted)' }}
                    label={{
                      value: 'observed accuracy %',
                      angle: -90,
                      position: 'insideLeft',
                      fontSize: 11,
                    }}
                  />
                  <ChartTooltip
                    formatter={(value) =>
                      typeof value === 'number' ? `${value.toFixed(1)}%` : String(value)
                    }
                    contentStyle={{ fontSize: 12, borderRadius: 8 }}
                  />
                  <Line
                    type="monotone"
                    dataKey="predicted"
                    stroke="var(--color-muted)"
                    strokeDasharray="5 4"
                    dot={false}
                    name="perfect calibration"
                  />
                  <Line
                    type="monotone"
                    dataKey="observed"
                    stroke="var(--color-accent)"
                    strokeWidth={2}
                    name="observed"
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-muted">
              Buckets with few documents carry wide uncertainty that this chart does not draw; the
              counts are {buckets.map((b) => `${b.label}: ${b.n}`).join(', ')}. A bucket of five
              documents resolves nothing.
            </p>
          </Card>

          <Card
            title="Localisation IoU distribution"
            description="Per-document mean IoU against the generator's boxes."
            className="mb-6"
          >
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={histogram(latest.perDocument.map((r) => r.localisation))}
                  margin={{ top: 10, right: 20, bottom: 20, left: 10 }}
                >
                  <CartesianGrid stroke="var(--color-line)" strokeDasharray="3 3" />
                  <XAxis dataKey="bucket" tick={{ fontSize: 11, fill: 'var(--color-muted)' }} />
                  <YAxis tick={{ fontSize: 11, fill: 'var(--color-muted)' }} />
                  <ChartTooltip contentStyle={{ fontSize: 12, borderRadius: 8 }} />
                  <ReferenceLine x="0.5–0.6" stroke="var(--color-warn)" strokeDasharray="4 4" />
                  <Bar dataKey="count" fill="var(--color-accent)" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>

          <Card title="The axis-order check">
            <div className="grid gap-5 md:grid-cols-3">
              <Stat
                label="mean IoU, declared convention"
                value={latest.orientation.meanIou.toFixed(3)}
                intervalOmitted="IoU is not bootstrapped; it is read against its transpose"
              />
              <Stat
                label="mean IoU, transposed"
                value={latest.orientation.meanTransposedIou.toFixed(3)}
                intervalOmitted="the comparison figure, on the same unbootstrapped basis"
              />
              <Stat
                label="verdict"
                value={latest.orientation.conventionLikelyWrong ? 'flagged' : 'consistent'}
                tone={latest.orientation.conventionLikelyWrong ? 'bad' : 'good'}
                intervalOmitted="a comparison of the two figures beside it"
              />
            </div>
            <p className="mt-4 text-xs leading-relaxed text-muted">
              The provider documents that detection coordinates are normalised to 0–1000. It does
              not document the order of the four numbers — <code>[ymin, xmin, ymax, xmax]</code> is
              only what its cookbook examples use. So every IoU is also computed under the
              transposed reading. If the transposed mean were systematically higher, the run would
              be flagged rather than published, which is cheaper than discovering it later as an
              unexplained localisation floor. Localisation accuracy on this run is{' '}
              {percent(latest.metrics.localisationAccuracy)}.
            </p>
          </Card>
        </>
      )}
    </>
  );
}

function histogram(values: number[]): Array<{ bucket: string; count: number }> {
  const buckets = Array.from({ length: 10 }, (_, i) => ({
    bucket: `${(i / 10).toFixed(1)}–${((i + 1) / 10).toFixed(1)}`,
    count: 0,
  }));
  for (const value of values) {
    const index = Math.min(9, Math.max(0, Math.floor(value * 10)));
    const bucket = buckets[index];
    if (bucket !== undefined) bucket.count += 1;
  }
  return buckets;
}

export const Route = createFileRoute('/calibration')({ component: Calibration });
