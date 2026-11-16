import { useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { Badge, Card, PageHeader, Table, Td, Th } from '@/components/ui.tsx';
import { rowsWithEvidence } from '@/lib/evidence.ts';
import { integer, percent } from '@/lib/format.ts';
import manifest from '@corpus/manifest.json' with { type: 'json' };

/**
 * The corpus browser.
 *
 * Ground truth beside any run's extraction, with the disagreements marked. The
 * per-field correctness in each evidence file is enough for that without
 * storing every extracted string, which keeps a committed evidence file a
 * readable size.
 */

interface ManifestDocument {
  id: string;
  index: number;
  language: string;
  templateId: string;
  difficulty: string;
  currency: string;
  digitScript: string;
  dateStyle: string;
  narrationMode: string;
  widthPx: number;
  heightPx: number;
  cleanPngBytes: number;
}

const DOCUMENTS = (manifest as unknown as { documents: ManifestDocument[] }).documents;

/**
 * Images are globbed lazily rather than eagerly: 200 page renders is 23 MiB,
 * and a browser that downloads all of them to show a list of twenty is not a
 * browser.
 */
const IMAGES = import.meta.glob<string>('@corpus/images/*.png', {
  query: '?url',
  import: 'default',
});

function imageLoader(id: string): (() => Promise<string>) | undefined {
  const key = Object.keys(IMAGES).find((k) => k.endsWith(`/${id}.png`));
  return key === undefined ? undefined : IMAGES[key];
}

function Thumbnail({ id }: { id: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const loader = imageLoader(id);
  if (loader === undefined) return <div className="h-24 w-20 rounded bg-line" />;
  if (url === null) {
    void loader().then(setUrl);
    return <div className="h-24 w-20 animate-pulse rounded bg-line" />;
  }
  return (
    <img
      src={url}
      alt={`page render of ${id}`}
      loading="lazy"
      className="h-24 w-20 rounded border border-line object-cover object-top"
    />
  );
}

const DIFFICULTY_TONE: Record<string, 'neutral' | 'good' | 'warn' | 'bad'> = {
  clean: 'good',
  light: 'neutral',
  moderate: 'warn',
  heavy: 'bad',
};

function CorpusBrowser() {
  const [language, setLanguage] = useState<string>('all');
  const [difficulty, setDifficulty] = useState<string>('all');
  const [selected, setSelected] = useState<string | null>(null);

  const runs = rowsWithEvidence();
  const [runId, setRunId] = useState<string>(runs.at(-1)?.id ?? '');
  const run = runs.find((r) => r.id === runId)?.evidence ?? null;
  const byDocument = new Map((run?.perDocument ?? []).map((r) => [r.documentId, r]));

  const filtered = DOCUMENTS.filter(
    (d) =>
      (language === 'all' || d.language === language) &&
      (difficulty === 'all' || d.difficulty === difficulty),
  );

  return (
    <>
      <PageHeader
        title="Corpus"
        lede={
          <>
            {DOCUMENTS.length} documents generated from labels, so ground truth is exact and free —
            including the bounding boxes, because the renderer knows where it put everything.
          </>
        }
      />

      <Card className="mb-6">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <Select
            label="language"
            value={language}
            onChange={setLanguage}
            options={['all', 'ar', 'en']}
          />
          <Select
            label="difficulty"
            value={difficulty}
            onChange={setDifficulty}
            options={['all', 'clean', 'light', 'moderate', 'heavy']}
          />
          {runs.length === 0 ? null : (
            <Select
              label="compare against"
              value={runId}
              onChange={setRunId}
              options={runs.map((r) => r.id)}
            />
          )}
          <span className="text-muted">{filtered.length} shown</span>
        </div>
      </Card>

      <Card>
        <Table>
          <thead>
            <tr>
              <Th>page</Th>
              <Th>id</Th>
              <Th>tags</Th>
              <Th align="end">score</Th>
              <Th>fields wrong in this run</Th>
            </tr>
          </thead>
          <tbody>
            {filtered.slice(0, 40).map((doc) => {
              const scored = byDocument.get(doc.id);
              const wrong = Object.entries(scored?.fieldCorrect ?? {})
                .filter(([, correct]) => !correct)
                .map(([field]) => field);
              return (
                <tr
                  key={doc.id}
                  className="cursor-pointer align-top hover:bg-line/30"
                  onClick={() => {
                    setSelected(selected === doc.id ? null : doc.id);
                  }}
                >
                  <Td>
                    <Thumbnail id={doc.id} />
                  </Td>
                  <Td>
                    <div className="font-medium">{doc.id}</div>
                    <div className="text-xs text-muted">
                      {doc.templateId} · {integer(doc.widthPx)}×{integer(doc.heightPx)}
                    </div>
                  </Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">
                      <Badge>{doc.language}</Badge>
                      <Badge tone={DIFFICULTY_TONE[doc.difficulty] ?? 'neutral'}>
                        {doc.difficulty}
                      </Badge>
                      <Badge>{doc.currency}</Badge>
                      {doc.digitScript === 'arabic-indic' ? <Badge>٠١٢ digits</Badge> : null}
                      {doc.dateStyle.startsWith('hijri') ? <Badge>Hijri</Badge> : null}
                      {doc.narrationMode === 'free_text' ? <Badge>judged</Badge> : null}
                    </div>
                  </Td>
                  <Td align="end">
                    {scored === undefined ? (
                      <span className="text-xs text-muted">—</span>
                    ) : (
                      percent(scored.weighted)
                    )}
                  </Td>
                  <Td>
                    {wrong.length === 0 ? (
                      <span className="text-xs text-muted">
                        {scored === undefined ? '—' : 'none'}
                      </span>
                    ) : (
                      <div className="flex flex-wrap gap-1">
                        {wrong.map((field) => (
                          <Badge key={field} tone="bad">
                            {field}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
        {filtered.length > 40 ? (
          <p className="mt-3 text-xs text-muted">
            Showing the first 40 of {filtered.length}. Narrow the filters to see the rest.
          </p>
        ) : null}
      </Card>
    </>
  );
}

function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: string[];
}) {
  return (
    <label className="flex items-center gap-1.5">
      <span className="text-muted">{label}</span>
      <select
        className="rounded-md border border-line bg-white px-2 py-1 text-xs"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
}

export const Route = createFileRoute('/corpus')({ component: CorpusBrowser });
