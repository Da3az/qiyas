import type { ReactNode } from 'react';

/**
 * A small markdown renderer, for the methodology page.
 *
 * Hand-rolled rather than pulling a parser in, because the input is a fixed
 * set of files in this repository rather than arbitrary user content. That
 * means the hard parts of a real parser — untrusted HTML, pathological
 * nesting, reference links — are not problems this has to solve, and nothing
 * is ever passed to `dangerouslySetInnerHTML`.
 *
 * It handles what the documents actually use: headings, paragraphs, bullet and
 * numbered lists, fenced code, tables, blockquotes, and inline bold, italic,
 * code and links.
 */

function inline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // One pass over the four inline forms. Code is matched first so a backtick
  // span containing an asterisk is not mangled into emphasis.
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const token = match[0];
    const key = `${keyPrefix}-${index++}`;
    if (token.startsWith('`')) {
      nodes.push(
        <code key={key} className="rounded bg-line/60 px-1 py-0.5 text-[0.85em]">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**')) {
      nodes.push(
        <strong key={key} className="font-semibold text-ink">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('[')) {
      const linkMatch = /\[([^\]]+)\]\(([^)]+)\)/.exec(token);
      nodes.push(
        <a key={key} href={linkMatch?.[2] ?? '#'} className="text-accent underline">
          {linkMatch?.[1] ?? token}
        </a>,
      );
    } else {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

function splitRow(line: string): string[] {
  return line
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => cell.trim());
}

export function Markdown({ source }: { source: string }) {
  const lines = source.split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    if (line.startsWith('```')) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').startsWith('```')) {
        body.push(lines[i] ?? '');
        i += 1;
      }
      i += 1;
      blocks.push(
        <pre
          key={key++}
          className="my-3 overflow-x-auto rounded-lg bg-ink/95 p-3 text-xs leading-relaxed text-white"
        >
          <code>{body.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading !== null) {
      const level = (heading[1] ?? '#').length;
      const text = heading[2] ?? '';
      const classes =
        level === 1
          ? 'mt-8 mb-3 text-lg font-semibold tracking-tight text-ink'
          : level === 2
            ? 'mt-7 mb-2 text-base font-semibold tracking-tight text-ink'
            : 'mt-5 mb-2 text-sm font-semibold text-ink';
      blocks.push(
        <p key={key++} className={classes}>
          {inline(text, `h${key}`)}
        </p>,
      );
      i += 1;
      continue;
    }

    if (line.startsWith('|') && (lines[i + 1] ?? '').includes('---')) {
      const header = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? '').startsWith('|')) {
        rows.push(splitRow(lines[i] ?? ''));
        i += 1;
      }
      blocks.push(
        <div key={key++} className="my-3 overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr>
                {header.map((cell, c) => (
                  <th
                    key={c}
                    className="border-b border-line pb-1.5 text-start font-medium text-muted"
                  >
                    {inline(cell, `th${key}-${c}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c} className="border-b border-line/60 py-1.5 pe-3 align-top">
                      {inline(cell, `td${key}-${r}-${c}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (/^[-*]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      const ordered = /^\d+\.\s+/.test(line);
      const items: string[] = [];
      while (i < lines.length) {
        const current = lines[i] ?? '';
        if (/^[-*]\s+/.test(current) || /^\d+\.\s+/.test(current)) {
          items.push(current.replace(/^([-*]|\d+\.)\s+/, ''));
          i += 1;
        } else if (current.startsWith('  ') && current.trim() !== '' && items.length > 0) {
          // Continuation of the previous item.
          items[items.length - 1] = `${items[items.length - 1] ?? ''} ${current.trim()}`;
          i += 1;
        } else break;
      }
      const ListTag = ordered ? 'ol' : 'ul';
      blocks.push(
        <ListTag
          key={key++}
          className={`my-3 space-y-1.5 ps-5 text-sm leading-relaxed ${ordered ? 'list-decimal' : 'list-disc'}`}
        >
          {items.map((item, index) => (
            <li key={index}>{inline(item, `li${key}-${index}`)}</li>
          ))}
        </ListTag>,
      );
      continue;
    }

    if (line.startsWith('> ')) {
      const quote: string[] = [];
      while (i < lines.length && (lines[i] ?? '').startsWith('> ')) {
        quote.push((lines[i] ?? '').slice(2));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={key++}
          className="my-3 border-s-2 border-accent/50 ps-3 text-sm leading-relaxed text-muted"
        >
          {inline(quote.join(' '), `bq${key}`)}
        </blockquote>,
      );
      continue;
    }

    if (/^-{3,}$/.test(line.trim())) {
      blocks.push(<hr key={key++} className="my-6 border-line" />);
      i += 1;
      continue;
    }

    const paragraph: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? '').trim() !== '' &&
      !/^[#>|`]|^[-*]\s|^\d+\.\s/.test(lines[i] ?? '')
    ) {
      paragraph.push(lines[i] ?? '');
      i += 1;
    }
    if (paragraph.length > 0) {
      blocks.push(
        <p key={key++} className="my-3 text-sm leading-relaxed text-muted">
          {inline(paragraph.join(' '), `p${key}`)}
        </p>,
      );
    } else {
      i += 1;
    }
  }

  return <div className="max-w-3xl">{blocks}</div>;
}
