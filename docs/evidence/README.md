# Evidence

Every number published anywhere in this repository — the README table, the dashboard,
`docs/evals.md` — is written here first, as JSON, with a provenance header. A figure
that does not appear in this directory with a complete header is not publishable,
because it cannot be reconstructed.

## Why a header rather than a filename

A filename can say `v0-accuracy.json`. It cannot say which model produced it, at which
thinking level, against which corpus, at what concurrency, under which price table, or
on what date. All of those change the number, and several of them change without any
code change on our side: a model id can be retired, a price can take effect on a
published future date, an ICU upgrade moves every Hijri date in the corpus.

So reproduction commands have a shelf life. The header records what was true when the
numbers were taken rather than implying they can be replayed forever.

## The header

```jsonc
{
  "provenance": {
    "version": "v0", // which extractor version this measured
    "startedAt": "2026-11-16T18:00:00.000Z",
    "profileHash": "...", // the frozen provider profile, price table included
    "corpusHash": "...", // the committed corpus manifest
    "promptHash": "...", // the prompt template before substitution
    "schemaHash": null, // null for v0, which sends no schema
    "n": 200, // documents
    "repeats": 1, // repeats per document
    "concurrency": 4, // in-flight calls
    "priceAsOf": "2026-11-16", // when the price table was read
    "priceEffectiveFrom": "2026-11-16", // which price row the cost column used
    "models": ["gemini-4-hydrogen"],
    "thinkingLevel": "LOW",
    "mediaResolution": "MEDIA_RESOLUTION_HIGH",
    "seed": 20261116,
    "spendCeilingUsd": 5,
    "nodeVersion": "v26.13.0",
    "sdkVersion": "3.3.0",
    "icuVersion": "78.3",
  },
  "calls": [/* one record per model call */],
  "metrics": {/* the scored result */},
}
```

`missingProvenanceFields()` in `packages/harness/src/run-record.ts` lists what must be
present, and a test asserts it against everything written here.

Four header fields are easy to leave out and each one makes a number
un-interpretable without it:

- **`concurrency`** — a serial run measures model latency; a concurrent run measures
  model latency plus our own queueing and rate-limit backoff. A p95 without its
  concurrency level is not a measurement of anything.
- **`priceAsOf` and `priceEffectiveFrom`** — two different dates. The first is when we
  read the price table, the second is which row the cost column actually used. The
  provider publishes no last-updated stamp on its pricing page, so the first can only
  ever be an observation date.
- **`repeats`** — distinguishes a single pass from a variance estimate. The confidence
  interval depends on it, and so does the cost.
- **`icuVersion`** — the Hijri calendar and the `Intl` numbering system come from the
  runtime's bundled ICU data. An upgrade moves the rendered corpus with no code change.

## Files

| File                    | Contents                                                  |
| ----------------------- | --------------------------------------------------------- |
| `provider-profile.json` | the frozen profile, serialised canonically, with its hash |

Rows of the results table are added here as each version runs. See
the repository README under "What is not run yet" for what is waiting on a credential.
