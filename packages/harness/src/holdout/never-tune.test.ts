import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PACKAGE_ROOT } from '../paths.ts';
import { loadManifest } from '../generator/corpus.ts';
import { selectHoldout } from './select.ts';

/**
 * The holdout is never tuned against, and this is the test that enforces it.
 *
 * A rule written only in documentation is a rule that gets broken by someone
 * who needed one more accuracy point on a Friday. The check below is static:
 * it reads the source and fails if anything on a tuning path can reach the
 * holdout at all.
 *
 * "Tuning path" means anything that decides what gets *sent* to a model or how
 * the corpus is built: the prompts, the schema, the version definitions, the
 * generator, the corpus specification. Those files may not import from
 * `holdout/`, directly or transitively, because an import is the mechanism by
 * which a holdout result would come to influence a prompt.
 */

const SRC = path.join(PACKAGE_ROOT, 'src');

/** Directories whose contents decide what is sent to a model, or what the corpus is. */
const TUNING_PATHS = ['versions', 'generator'];

/** The one directory that is allowed to read the holdout. */
const HOLDOUT_DIR_NAME = 'holdout';

async function listSourceFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listSourceFiles(full)));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

/**
 * Remove block and line comments, leaving code.
 *
 * Crude but sufficient for this purpose: the files it runs on contain no
 * string literal holding `//` or `/*`, and the test asserts an absence, so a
 * stripper that removed too little would only make the check stricter.
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');
}

function importSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  for (const match of source.matchAll(
    /(?:^|\n)\s*(?:import|export)[^;\n]*?from\s+['"]([^'"]+)['"]/g,
  )) {
    if (match[1] !== undefined) specifiers.push(match[1]);
  }
  for (const match of source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    if (match[1] !== undefined) specifiers.push(match[1]);
  }
  return specifiers;
}

/** Resolve a relative specifier against the importing file, to a source path. */
function resolveLocal(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  return path.resolve(path.dirname(fromFile), specifier);
}

async function buildImportGraph(): Promise<Map<string, string[]>> {
  const files = await listSourceFiles(SRC);
  const graph = new Map<string, string[]>();
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    const edges: string[] = [];
    for (const specifier of importSpecifiers(source)) {
      const resolved = resolveLocal(file, specifier);
      if (resolved !== null) edges.push(resolved);
    }
    graph.set(file, edges);
  }
  return graph;
}

function reachesHoldout(
  file: string,
  graph: Map<string, string[]>,
  seen = new Set<string>(),
): string[] | null {
  if (seen.has(file)) return null;
  seen.add(file);
  for (const target of graph.get(file) ?? []) {
    if (target.includes(`${path.sep}${HOLDOUT_DIR_NAME}${path.sep}`)) {
      return [file, target];
    }
    const deeper = reachesHoldout(target, graph, seen);
    if (deeper !== null) return [file, ...deeper];
  }
  return null;
}

describe('no tuning path can reach the holdout', () => {
  it.each(TUNING_PATHS)('%s/ does not import from holdout/, even transitively', async (area) => {
    const graph = await buildImportGraph();
    const offenders: string[] = [];

    for (const file of graph.keys()) {
      if (!file.includes(`${path.sep}${area}${path.sep}`)) continue;
      if (file.endsWith('.test.ts')) continue;
      const chain = reachesHoldout(file, graph);
      if (chain !== null) {
        offenders.push(chain.map((f) => path.relative(SRC, f)).join(' -> '));
      }
    }

    expect(
      offenders,
      `these files can reach the holdout, which is how a holdout result comes to influence a prompt:\n${offenders.join('\n')}`,
    ).toEqual([]);
  });

  it.each([
    ['versions', 'prompt.ts'],
    ['generator', 'corpus-spec.ts'],
  ])('keeps %s/%s free of any holdout reference in code', async (dir, file) => {
    // Comments are stripped first, on purpose. A prose comment explaining why
    // the holdout exists is exactly what these files *should* contain —
    // `corpus-spec.ts` says the holdout is photographs because the pipeline
    // cannot simulate perspective, and that sentence is the reason the
    // limitation is credible. What must not appear is a *code* reference, or a
    // specific document id.
    const source = stripComments(await readFile(path.join(SRC, dir, file), 'utf8'));
    expect(source.toLowerCase()).not.toContain('holdout');
    expect(source).not.toMatch(/doc-\d{4}/);
  });

  it('finds the rule testable: the check can actually fail', async () => {
    // A guard that cannot fail is not a guard. This asserts the traversal
    // detects a reference when one exists, using the holdout's own loader,
    // which legitimately imports it.
    const graph = await buildImportGraph();
    const loader = path.join(SRC, 'holdout', 'loader.ts');
    expect(graph.has(loader)).toBe(true);
    const selfReference = reachesHoldout(path.join(SRC, 'holdout', 'print-sheet.ts'), graph);
    expect(selfReference).not.toBeNull();
  });
});

describe('the selection is a property of the corpus, not of who ran it', () => {
  it('is deterministic', async () => {
    const manifest = await loadManifest();
    const a = selectHoldout(manifest.documents).map((d) => d.id);
    const b = selectHoldout(manifest.documents).map((d) => d.id);
    expect(a).toEqual(b);
  });

  it('covers both languages and every difficulty tag', async () => {
    // A uniform 25-document draw could easily come back nineteen English or
    // with no heavily degraded documents at all, and the holdout's purpose is
    // to probe the same distribution the synthetic set covers.
    const manifest = await loadManifest();
    const chosen = selectHoldout(manifest.documents);
    const byId = new Map(manifest.documents.map((d) => [d.id, d]));
    const languages = new Set(chosen.map((d) => byId.get(d.id)?.language));
    const difficulties = new Set(chosen.map((d) => byId.get(d.id)?.difficulty));
    expect(languages).toEqual(new Set(['ar', 'en']));
    expect(difficulties.size).toBeGreaterThanOrEqual(3);
  });

  it('selects exactly the declared number of documents', async () => {
    const manifest = await loadManifest();
    expect(selectHoldout(manifest.documents)).toHaveLength(25);
  });

  it('never selects the same document twice', async () => {
    const manifest = await loadManifest();
    const chosen = selectHoldout(manifest.documents);
    expect(new Set(chosen.map((d) => d.id)).size).toBe(chosen.length);
  });
});
