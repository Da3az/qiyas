import { useState } from 'react';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Badge, Card, PageHeader, Table, Td, Th } from '@/components/ui.tsx';
import { trpc } from '@/lib/trpc.ts';
import { cost, milliseconds } from '@/lib/format.ts';

/**
 * The playground: one document, the extraction beside the page, with each
 * field's box drawn on hover.
 *
 * The verification badge next to each value is the part that matters. It is
 * the model-free check — a mod-97 checksum, a cross-footed total — not a
 * confidence score, so a reviewer can see *why* a value is trusted rather than
 * being told that it is.
 */

interface BoxMap {
  [field: string]: [number, number, number, number] | null;
}

interface ExtractionOutputShape {
  [key: string]: unknown;
  boxes: BoxMap;
}

interface CheckResult {
  id: string;
  outcome: 'pass' | 'fail' | 'not-applicable';
  detail: string;
}

/** Which independent check speaks to which field, for the badge. */
const FIELD_CHECKS: Record<string, string> = {
  beneficiaryIban: 'iban_mod97',
  totalDebited: 'debit_identity',
  amount: 'debit_identity',
  totalFees: 'debit_identity',
};

/**
 * Render a field value without ever producing "[object Object]".
 *
 * Every scalar in the extraction schema is a string, so a non-string here
 * means the response did not match the schema — which is worth showing as
 * such rather than silently flattening.
 */
function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value) ?? 'unrenderable';
}

function Playground() {
  const navigate = useNavigate({ from: '/playground' });
  const [jobId, setJobId] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const upload = useMutation({
    mutationFn: async (file: File) => {
      setError(null);
      const presigned = await trpc.createUpload.mutate({
        mimeType: file.type as 'image/png' | 'image/jpeg' | 'image/webp',
        bytes: file.size,
      });
      // Straight to object storage. The binary never passes through the API,
      // which is why tRPC is a reasonable choice for everything else here.
      const response = await fetch(presigned.url, {
        method: 'PUT',
        body: file,
        headers: presigned.requiredHeaders,
      });
      if (!response.ok) throw new Error(`upload failed: ${response.status}`);
      return trpc.enqueue.mutate({
        storageKey: presigned.storageKey,
        mimeType: file.type,
        bytes: file.size,
      });
    },
    onSuccess: (result) => {
      setJobId(result.jobId);
    },
    onError: (err: Error) => {
      setError(err.message);
    },
  });

  const result = useQuery({
    queryKey: ['result', jobId],
    enabled: jobId !== null,
    // The job takes seconds. Polling beats a websocket for one page that one
    // person is looking at.
    refetchInterval: (query) =>
      (query.state.data as { job?: { status?: string } } | undefined)?.job?.status === 'succeeded'
        ? false
        : 1_500,
    queryFn: async () => (jobId === null ? null : trpc.getResult.query({ jobId })),
  });

  const data = result.data as
    | {
        job: { id: string; status: string; version: string };
        imageUrl: string | null;
        extraction: {
          output: ExtractionOutputShape;
          modelUsed: string;
          escalated: boolean;
          escalationReasons: string[];
          verification: CheckResult[];
          costUsd: number;
          latencyMs: number;
        } | null;
      }
    | null
    | undefined;

  const extraction = data?.extraction ?? null;
  const checks = new Map((extraction?.verification ?? []).map((c) => [c.id, c]));

  return (
    <>
      <PageHeader
        title="Playground"
        lede="Upload a transfer receipt. The page goes straight to object storage; the extraction comes back with a bounding box and a model-free verification badge per field."
      />

      <Card className="mb-6">
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="text-sm"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file !== undefined) upload.mutate(file);
          }}
        />
        {upload.isPending ? <p className="mt-2 text-xs text-muted">uploading…</p> : null}
        {error === null ? null : (
          <p className="mt-2 text-xs text-bad">
            {error}. The service and worker need to be running: see the README.
          </p>
        )}
      </Card>

      {data === null || data === undefined ? null : (
        <>
          <Card className="mb-6">
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <span>
                status{' '}
                <Badge tone={data.job.status === 'succeeded' ? 'good' : 'neutral'}>
                  {data.job.status}
                </Badge>
              </span>
              <span>version {data.job.version}</span>
              {extraction === null ? null : (
                <>
                  <span>model {extraction.modelUsed}</span>
                  <span>{cost(extraction.costUsd)}</span>
                  <span>{milliseconds(extraction.latencyMs)}</span>
                  <span>
                    {extraction.escalated ? (
                      <Badge tone="warn">escalated</Badge>
                    ) : (
                      <Badge tone="good">no escalation</Badge>
                    )}
                  </span>
                  <button
                    type="button"
                    className="ms-auto rounded-md border border-line px-2 py-1 hover:bg-line/40"
                    onClick={() => {
                      // TanStack Router wants `from` on every navigation, so a
                      // relative path cannot silently resolve against the
                      // wrong route.
                      void navigate({ to: '/runs', search: { job: data.job.id } });
                    }}
                  >
                    run detail
                  </button>
                </>
              )}
            </div>
            {extraction !== null && extraction.escalated ? (
              <p className="mt-2 text-xs text-muted">
                escalated because: {extraction.escalationReasons.join('; ')}
              </p>
            ) : null}
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Page">
              {data.imageUrl === null ? (
                <p className="text-sm text-muted">no image</p>
              ) : (
                <div className="relative inline-block">
                  <img
                    src={data.imageUrl}
                    alt="uploaded document"
                    className="max-w-full rounded border border-line"
                  />
                  {Object.entries(extraction?.output.boxes ?? {}).map(([field, box]) => {
                    if (box === null) return null;
                    const [ymin, xmin, ymax, xmax] = box;
                    const active = hovered === field;
                    return (
                      <span
                        key={field}
                        className="pointer-events-none absolute rounded-sm border-2 transition-opacity"
                        style={{
                          // The box convention is [ymin, xmin, ymax, xmax]
                          // normalised to 0-1000, which is what the prompt asks
                          // for explicitly rather than relying on a default.
                          top: `${ymin / 10}%`,
                          insetInlineStart: `${xmin / 10}%`,
                          height: `${(ymax - ymin) / 10}%`,
                          width: `${(xmax - xmin) / 10}%`,
                          borderColor: active ? 'var(--color-accent)' : 'var(--color-warn)',
                          opacity: active ? 1 : 0.25,
                        }}
                      />
                    );
                  })}
                </div>
              )}
            </Card>

            <Card title="Fields" description="Hover a row to highlight its box.">
              <Table>
                <thead>
                  <tr>
                    <Th>field</Th>
                    <Th>value</Th>
                    <Th>verification</Th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(extraction?.output ?? {})
                    .filter(([key]) => key !== 'boxes' && key !== 'fees')
                    .map(([field, value]) => {
                      const check = checks.get(FIELD_CHECKS[field] ?? '');
                      return (
                        <tr
                          key={field}
                          onMouseEnter={() => {
                            setHovered(field);
                          }}
                          onMouseLeave={() => {
                            setHovered(null);
                          }}
                          className="hover:bg-line/30"
                        >
                          <Td className="text-xs text-muted">{field}</Td>
                          <Td>
                            {value === null ? (
                              <span className="text-xs text-muted italic">not on the page</span>
                            ) : (
                              stringify(value)
                            )}
                          </Td>
                          <Td>
                            {check === undefined ? (
                              <span className="text-xs text-muted">—</span>
                            ) : (
                              <Badge
                                tone={
                                  check.outcome === 'pass'
                                    ? 'good'
                                    : check.outcome === 'fail'
                                      ? 'bad'
                                      : 'neutral'
                                }
                              >
                                {check.id}: {check.outcome}
                              </Badge>
                            )}
                          </Td>
                        </tr>
                      );
                    })}
                </tbody>
              </Table>
              <p className="mt-3 text-xs leading-relaxed text-muted">
                The badge is a model-free check, not a confidence score: a mod-97 checksum, a
                cross-footed total, a box inside the page. That is also what the router escalates on
                — routing on self-reported confidence would route on the same machinery that
                produced the error.
              </p>
            </Card>
          </div>
        </>
      )}
    </>
  );
}

export const Route = createFileRoute('/playground')({ component: Playground });
