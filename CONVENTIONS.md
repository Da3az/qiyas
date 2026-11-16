# Conventions

Rules that are not obvious from reading the code, with the reason each one exists.
Where a rule exists because of a specific provider behaviour, the behaviour is stated —
a rule without its reason gets relaxed by the next person who finds it inconvenient.

## Toolchain

- **Node 26 (Lithium)**, the current Active LTS line. Pinned in `.node-version`.
- **TypeScript 6.0.3, not 7.x.** TypeScript 7 is the native Go compiler and ships
  without a stable programmatic API until 7.1, so `typescript-eslint` — whose peer range
  is `>=4.8.4 <6.1.0` — cannot run against it. Typed lint coverage is worth more here
  than compile speed on a repo this size.
- **Drizzle pinned exactly at 0.45.4.** `1.0.0-rc.5` is published under the `rc` tag
  only; no release candidate goes in.
- Every dependency is pinned to an exact version. No `^`, no `~`, no `latest`.
- `pnpm` workspaces. Build scripts are opt-in via `allowBuilds` in
  `pnpm-workspace.yaml`, so a transitive postinstall cannot run unreviewed.

## Repository layout

```
packages/schema    the frozen contract: Zod schema, FIELD_SPEC, provider profile
packages/harness   the generator, the extractor versions, the scorer, the statistics
packages/api       Fastify + tRPC
packages/worker    BullMQ consumer
packages/web       React + Vite SPA, static output
```

`packages/schema` has **one runtime dependency, Zod**, and declares no ambient globals
beyond the language. It is imported by the browser bundle, so a `node:` import or a
`TextEncoder` reference in it would drag either `@types/node` or the DOM lib into a
package that needs neither.

## The model boundary

- **The harness is the only thing that calls a real model.** Nothing in `api`,
  `worker`, `web` or `schema` constructs a provider client.
- **`evals` is a separate command from `test`.** `pnpm test` never touches the network;
  `vitest.config.ts` sets `QIYAS_NO_NETWORK=1` for the whole suite and the provider
  client refuses to construct when it is set.
- Provider responses in unit tests are mocked with **MSW**. The handler API is
  `http.get` / `http.post` and `HttpResponse.json` — never v1's `rest.*`. Note that MSW
  3 renamed `onUnhandledRequest` to `onUnhandledFrame` and replaced `handleRequest()`
  with `defineNetwork()`; the handler syntax itself is unchanged from v2.
- **Vitest globals only** (`vi.*`, `describe`, `it`, `expect`). Never `jest.*`.

## Per-call record set

Every model call persists a record. Persisted, not logged — a figure in the README has
to be reconstructable from stored rows, and a log line that has rotated away is not
evidence.

| Field                                     | Note                                                                             |
| ----------------------------------------- | -------------------------------------------------------------------------------- |
| `inputTokens`                             | `usageMetadata.promptTokenCount`. **Cache-inclusive.**                           |
| `cachedTokens`                            | `usageMetadata.cachedContentTokenCount`                                          |
| `outputTokens`                            | `usageMetadata.candidatesTokenCount`                                             |
| `thinkingTokens`                          | `usageMetadata.thoughtsTokenCount`. **Additive to output, not contained in it.** |
| `finishReason`                            | classified, see below                                                            |
| `modelId`                                 | the exact pinned id                                                              |
| `thinkingLevel`                           | always `LOW`; see the profile for why                                            |
| `mediaResolution`                         | always `MEDIA_RESOLUTION_HIGH`                                                   |
| `seed`                                    | recorded, not relied on                                                          |
| `promptHash`, `schemaHash`, `profileHash` | content hashes                                                                   |
| `latencyMs`                               | per-request, excluding rate-limit backoff                                        |
| `attempt`                                 | 1-based                                                                          |

**An absent token field is zero, never missing.** `cachedContentTokenCount` is omitted
entirely rather than set to `0` when nothing cached, and `candidatesTokenCount` has been
observed absent on a truncated response. A `=== 0` check or a `??` that falls through to
`undefined` turns a real reading into a hole in the cost column.

**Cost is computed from these numbers, never estimated.** Billable uncached input is
`promptTokenCount - cachedContentTokenCount`, because adding the two double-counts.
Billable output is `candidatesTokenCount + thoughtsTokenCount`, because thinking tokens
bill at the output rate.

## Finish reasons are classified, never lumped

`FinishReason` has 24 members in the installed SDK, and they are not interchangeable.
The classifier maps them onto distinct outcomes:

| Outcome            | Finish reasons                                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ok`               | `STOP` with a non-empty candidate                                                                                                                                        |
| `truncated`        | `MAX_TOKENS`                                                                                                                                                             |
| `continuation`     | `CONTINUATION`                                                                                                                                                           |
| `refused`          | `SAFETY`, `PROHIBITED_CONTENT`, `BLOCKLIST`, `SPII`, `RECITATION`, `PUP_LIMITED_DISABLED`, `MODEL_ARMOR`, `IMAGE_SAFETY`, `IMAGE_PROHIBITED_CONTENT`, `IMAGE_RECITATION` |
| `language_refusal` | `LANGUAGE`                                                                                                                                                               |
| `malformed`        | `MALFORMED_RESPONSE`, `MALFORMED_FUNCTION_CALL`                                                                                                                          |
| `empty`            | `STOP` with an empty candidate                                                                                                                                           |
| `other`            | everything else, including an absent finish reason                                                                                                                       |

Five rules follow, and every one of them comes from a real failure:

1. **`STOP` is necessary but not sufficient.** Success and empty are not mutually
   exclusive: `finishReason: STOP` with `parts: [{}]` and zero output tokens has been
   reproduced. Assert a non-empty candidate separately.
2. **`MAX_TOKENS` is not a parse failure.** `maxOutputTokens` is a ceiling shared
   between thinking and output, so hitting it mid-reasoning returns empty output that
   looks exactly like unparseable JSON. Misattributing it corrupts parse-failure rate —
   the one metric v1 is supposed to drive to zero. A run asserts zero truncated
   finishes.
3. **Never collapse an outcome into `""` or `{}`.** A `|| ""` fallback is what made a
   safety refusal count as a successful empty extraction in a first-party library. An
   ESLint rule rejects `|| ""` in this repo for exactly that reason.
4. **Never write a closed `switch` on `FinishReason`.** The SDK added members as
   recently as 3.3.0. Always have a `default`.
5. **A stream that ends without a finish reason is a failure, not a completion.**

## Provider configuration

Frozen in `packages/schema/src/provider-profile.ts` and hashed into every run record.
The non-obvious choices:

- **Legacy `generateContent`, not the Interactions API.** The Interactions API is the
  provider's current recommendation, but explicit context caching and the Batch API
  exist only on the legacy surface, and this project needs to measure the first and
  spend less with the second. Stated in the README because it looks like the wrong
  choice until you know why.
- **`responseJsonSchema`, not `responseSchema`.** The latter takes an OpenAPI 3.0 proto
  subset that rejects `type: ["string","null"]` and has no `$ref`/`$defs`.
- **`apiVersion: 'v1beta'` pinned.** SDK 3.0.0 changed the default from `v1beta` to
  `v1`, which silently changes the endpoint across a major bump.
- **No sampling parameters are sent at all** — no `temperature`, `topP`, `topK`,
  `candidateCount`, `presencePenalty` or `frequencyPenalty`. They are documented as
  silently ignored on the current model generation, unsupported, or hard errors.
  Recording a value the provider discards would describe a run that did not happen.
- **`thinkingLevel` only, never `thinkingBudget`.** Sending both returns a 400 on
  Gemini 4.
- **Exact model ids, never an alias and never a `-preview` suffix.** Alias builds change
  on two weeks' notice.

## Schema on the wire

- The Zod schema in `receipt.ts` is the single source of truth. The wire schema is
  **derived** from it by the sanitiser, so the two cannot drift.
- **Every response is validated locally against the full Zod schema**, regardless of
  structured output. `required` is advisory, and only explicit `enum` arrays are
  genuinely constrained.
- Property order is `identity → evidence → derived` and is handed over as
  `propertyOrdering`. Decoding is autoregressive; a derived total placed before the
  values it derives from is committed to before the model has read them.
- The wire schema carries a **canary enum** whose values appear nowhere in the prompt or
  the corpus. Unsupported keywords are silently stripped rather than rejected, so a 200
  is not evidence the grammar ran — the canary is.

## Money and numbers

- **Integer minor units end-to-end.** No monetary value is ever a float.
- The rounding mode is **half away from zero**, declared once in `money.ts` and used by
  both the generator and the scorer.
- **A comparator never strips characters it does not understand.** A numeric comparator
  that filters its input to `[0-9.-]` deletes Arabic-Indic digits instead of failing on
  them, which scores a wrong amount as a perfect match. An unparseable value is an
  outcome; there is a regression test for that exact shape.
- Normalisation runs in the **extractor version**, not in the scorer. If the scorer
  normalised, the locale work in v2 would be unmeasurable because v0's output would
  already have been repaired before comparison.

## Locale

- Every `Intl` call pins the calendar **and** the numbering system explicitly
  (`-u-ca-islamic-umalqura-nu-latn`). Defaults are ICU-version dependent, so a bare
  locale tag can yield different digits after a runtime upgrade.
- Characters that are invisible when rendered — bidi controls, tatweel, combining marks,
  no-break spaces — are written as `\u` escapes or built from escaped pattern strings.
  A literal is unreviewable in a diff and does not survive a copy-paste.
- Only Arabic-Indic digits U+0660–U+0669 are converted. U+06F0–U+06F9 are Persian and
  Urdu; the generator never emits them, because including them would inflate the
  measured locale-fix gain with an artifact of our own corpus.

## Fastify and the worker

- One canonical JSON log line per request, emitted from the outermost hook's
  `try`/`finally`, carrying `request_id`, `job_id`, `status` and `db_ms`. No
  `console.log` — an ESLint rule enforces it outside CLI entry points.
- A model-API failure is an **expected condition**, not a 500: timeout, overload,
  refusal and spend-cap are each a typed error with its own status.
- Drizzle: `drizzle-kit generate`, review the SQL diff, then `migrate`. Never `push`,
  never auto-migrate on boot.

## Frontend

- `@base-ui/react` is the npm scope. **Never `@base-ui-components/react`** — that is an
  abandoned release candidate. Base UI uses `render` props, not `asChild`.
- TanStack Router: always pass `from` to `useNavigate`/`Link`. Never hand-edit
  `routeTree.gen.ts`.
- Right-to-left support uses CSS logical properties and a mirrored layout, with `Intl`
  numbering pinned explicitly for the same reason as above.

## Evidence

Numbers live in `docs/evidence/` as JSON with a provenance header recording the full run
parameters: profile hash, corpus hash, prompt hash, schema hash, N, repeats,
concurrency, date, and the price table's as-of date. A number without that header is not
publishable, because it cannot be reconstructed.

## Attribution

Commit messages, PR bodies, code comments, docs and README carry no tool, model or
assistant attribution of any kind. A commit message contains the message and nothing
else.
