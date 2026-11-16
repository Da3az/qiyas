import { useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { Card, PageHeader } from '@/components/ui.tsx';
import { Markdown } from '@/components/markdown.tsx';
import evals from '@docs/evals.md?raw';
import corpus from '@docs/corpus.md?raw';
import holdout from '@docs/holdout.md?raw';
import ciGate from '@docs/ci-gate.md?raw';
import judge from '@docs/judge.md?raw';

/**
 * The methodology pages, rendered from the same markdown files the repository
 * ships.
 *
 * Imported as raw source rather than copied into components, so the dashboard
 * and the documentation cannot drift apart — there is only one text.
 */

const DOCUMENTS = [
  { id: 'evals', label: 'How the numbers are measured', source: evals },
  { id: 'corpus', label: 'The corpus', source: corpus },
  { id: 'holdout', label: 'The holdout set', source: holdout },
  { id: 'ci-gate', label: 'The regression gate', source: ciGate },
  { id: 'judge', label: 'The judge', source: judge },
] as const;

function Methodology() {
  const [active, setActive] = useState<string>('evals');
  const document = DOCUMENTS.find((d) => d.id === active) ?? DOCUMENTS[0];

  return (
    <>
      <PageHeader
        title="Methodology"
        lede="The same markdown the repository ships, rendered here so the dashboard and the documentation cannot drift apart."
      />

      <div className="mb-5 flex flex-wrap gap-1.5">
        {DOCUMENTS.map((doc) => (
          <button
            key={doc.id}
            type="button"
            onClick={() => {
              setActive(doc.id);
            }}
            className={
              doc.id === active
                ? 'rounded-md bg-ink px-2.5 py-1.5 text-xs font-medium text-white'
                : 'rounded-md border border-line px-2.5 py-1.5 text-xs text-muted hover:bg-line/40'
            }
          >
            {doc.label}
          </button>
        ))}
      </div>

      <Card>
        <Markdown source={document.source} />
      </Card>
    </>
  );
}

export const Route = createFileRoute('/methodology')({ component: Methodology });
