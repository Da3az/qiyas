# Qiyas

Arabic/English transfer-receipt images in, validated JSON out. The extractor is the
excuse. **The table is the project.**

## Results

One row per version. **One intervention per row** — never two, because two changes in
one row buy a number nobody can attribute. Every accuracy figure carries its interval,
because a point estimate on 200 documents is a number with a ±1 point shadow and
publishing it bare is the thing this repository exists not to do.

| Version            | Intervention (the single change)                                 | Synthetic accuracy (n=200) | Holdout accuracy (n=25)  | Cost / doc | Escalation | Reproduce                    |
| ------------------ | ---------------------------------------------------------------- | -------------------------- | ------------------------ | ---------- | ---------- | ---------------------------- |
| **majority-class** | never looks at the document; zero model calls                    | **10.0% ± 0.9**            | not run — unphotographed | $0.0000    | —          | `pnpm evals:baseline`        |
| **v0** naive       | prose prompt, no schema, no validation, no locale handling       | not run — no credential    | not run — no credential  | not run    | —          | `pnpm evals -- --version=v0` |
| **v1** constrained | **+** sanitised response schema and local validation             | not run — no credential    | not run — no credential  | not run    | —          | `pnpm evals -- --version=v1` |
| **v2** locale      | **+** locale normalisation chain, Hijri dates, currency lexicon  | not run — no credential    | not run — no credential  | not run    | —          | `pnpm evals -- --version=v2` |
| **v3** routed      | **+** cheap model first, escalating on a failed model-free check | not run — no credential    | not run — no credential  | not run    | not run    | `pnpm evals -- --version=v3` |

**The model rows are empty because no `GEMINI_API_KEY` is configured in this
environment, not because they are pending a write-up.** Everything that produces them —
the corpus, the prompts, the schema sanitiser, the scorer, the statistics, the router,
the gate — is built, tested and committed; the five commands above are the whole of
what is left. Putting plausible numbers in those cells would make this table exactly
the kind of artifact it was built to argue against. See [What is not run yet](#what-is-not-run-yet).

### Reading the two accuracy columns

They are **not** the same measurement and must not be read as one.

- **Synthetic (n=200)** is measured on the generated corpus. The interval is a cluster
  bootstrap over documents — 10,000 resamples, resampling whole documents rather than
  field comparisons, because the 13 fields on one page are not 13 independent trials.
  Half-width on the majority-class row: **±0.92 points**.
- **Holdout (n=25)** is measured on documents that were **printed on office paper and
  photographed with a phone**, never scanned. At n≈25 clustered by document the interval
  is roughly **±13 points** — fourteen times wider. Printing the two side by side to the
  same precision would be a comparison a skeptic takes apart in one line, so the widths
  are stated every time the numbers are.

The holdout exists because the degradation pipeline **structurally cannot** simulate
the thing that actually breaks production document extraction: real optics, sensor
noise, paper texture, page curl and keystone. The imaging library in use has no
perspective transform, so no amount of added blur and JPEG artifacting produces that
class of defect. Photographs do. The holdout is never tuned against, and that is
enforced by a test rather than a promise — see [The holdout](#the-holdout).

### How many points are free

**10.0% ± 0.9 of the headline is free.** The majority-class row answers every field
with the most common value in the corpus and never looks at the page: zero model calls,
zero tokens, $0.00. Any version that cannot clear it has learned nothing, and a reader
who does not know where the floor is cannot tell whether 72% is good.

That row also calibrates the error classes, which is the less obvious reason it is
there. It omits 30.5% of present fields, substitutes a _plausible_ value on 20.5%, and
fabricates nothing — because a constant answer is never an invention. A version whose
plausible-substitution rate is near 20% is not doing better than guessing on that axis
regardless of what its accuracy says.

```
pnpm evals:baseline     # writes docs/evidence/majority-class.json
```

## The one failure mode it still gets wrong

**All-numeric dates. The harness resolves them with a fixed day/month/year assumption,
and on 3 of the 200 documents that assumption is wrong by construction — so a perfectly
correct reading is scored as an error.**

81 of 200 documents print the value date in a style that does not identify the field
order from the string alone (`dmy-slash`, `mdy-slash`, `dmy-dot`). On **27** of those
the day is ≤ 12 and differs from the month, so the printed string is genuinely
reversible: `doc-0000` prints `04/12/2026` and the truth is 12 April 2026.

The prompt asks for the date **exactly as printed**, deliberately — pushing calendar
conversion into the model's decoding puts it somewhere it cannot be inspected. So the
model transcribes `04/12/2026` and is right. The resolution happens afterwards in
`parseDateLocale`, which defaults to `dmy`. On the 24 `dmy-*` documents the default
matches the printing convention and the field scores correct. On the **3 `mdy-slash`**
documents it does not, and the field scores wrong no matter what any model returns.

`valueDate` carries weight 2 of 23, so the ceiling cost is
`3/200 × 2/23 = 0.13 points` of weighted field accuracy — **smaller than the ±0.92
interval on the number it sits inside**. That is the honest reason it was not caught by
looking at the headline: it cannot be. It was found by enumerating the corpus.

**Why it is still here.** The two available fixes are both worse:

1. _Hand the scorer the generator's declared order._ The scorer would then grade using
   information that is not on the page and that the production service would not have
   either. The number would go up and mean less.
2. _Exclude the ambiguous documents._ That silently narrows the corpus to the cases the
   scorer already handles, which is the measurement equivalent of marking your own work.

In production the order comes from a per-tenant locale setting — a configuration input,
not something recoverable from pixels. The corpus prints one date per document, so
there is no second date to cross-check against. Until the service grows that setting,
the correct thing to do with 0.13 points of known, bounded, signed error is to publish
it, which is what this section is.

The counts, the three document ids, the 0.13-point bound and both directions of the
comparison are pinned in a test, so the defect cannot drift without failing the build.
The full write-up is in [docs/evals.md](docs/evals.md#ambiguous-dates--a-known-bounded-signed-defect-in-this-scorer).

```
pnpm exec vitest run packages/harness/src/scoring/ambiguous-dates.test.ts
```

## Localisation and calibration

Two things are scored that an accuracy column cannot express, and both feed the router.

```mermaid
flowchart LR
  P[page image] --> M[model]
  M --> V["values<br/>(strings, as printed)"]
  M --> B["boxes<br/>[ymin,xmin,ymax,xmax]<br/>0–1000"]

  V --> N["normalisation chain<br/>text · numeric · identifier · date"]
  N --> C["comparator per field<br/>exact · money · iban · date<br/>textSimilarity · feeArraySetByLabel"]
  C --> A[weighted accuracy]

  B --> I["IoU vs ground-truth box<br/>+ the transposed reading"]
  I --> L[localisation accuracy]
  I --> O{"convention<br/>likely wrong?"}

  V --> K["model-free checks<br/>iban_mod97 · debit_identity<br/>vat_rate · boxes_in_page"]
  K --> CAL[reliability diagram]
  K --> R{"any check failed?"}
  R -->|yes| ESC[escalate to the strong model]
  R -->|no| ACC[accept the cheap answer]
```

**Localisation is scored separately from value, on purpose.** A right value in the wrong
place is a different failure from a wrong value, and averaging them together hides which
one a system has. A model that reads the amount correctly but points at the fee line has
not grounded its answer; on a real document that is the difference between a review a
human finishes in two seconds and one they have to hunt through. Per-field IoU
thresholds vary — 0.5 for most fields, 0.3 for the three-letter currency code because a
small box makes IoU unforgiving for reasons unrelated to finding the field, 0.4 for the
multi-line narration because clipping a trailing line is a hit, not a miss.

**Every box is also scored under the transposed axis reading.** The provider documents
the 0–1000 normalised _range_ but not the axis _order_, so the prompt states
`[ymin, xmin, ymax, xmax]` explicitly rather than relying on a default that is not
written down anywhere. The scorer computes both readings on every box and reports
`meanTransposedIou` beside `meanIou`; if the transposed number is ever the larger one,
`conventionLikelyWrong` fires and the whole localisation column is suspect rather than
quietly halved. On the majority-class row: mean IoU 0.023, transposed 0.007 — the right
ordering, measured rather than assumed.

**Calibration comes from grounding, not from the model.** Not logprobs: the provider's
backend rejects them on the pinned models and the newer API surface does not expose
them at all. Not self-reported confidence either, because that is produced by the same
machinery that produced the error — asking a model how sure it is routes on the error's
own opinion of itself. The signal is the four **model-free** checks: an IBAN mod-97
checksum, the debit identity (`amount + totalFees = totalDebited`), the VAT rate, and
whether every box falls inside the page. Documents are bucketed by how many applicable
checks passed, and the reliability diagram asks whether a bucket's accuracy tracks its
check-pass share. Those same four checks are what v3 escalates on.

The four are **pairwise variable-disjoint**, and that claim is machine-checked rather
than asserted: `overlappingCheckPairs` fails the build if any two of them read the same
field. Two checks that share a variable fail together, and counting them as two
independent signals is how a confidence number gets inflated for free.

## Cost, caching, and the escalation breakeven

**The caching result is negative, and it is in the table as a negative.** Three
independent reasons, each sufficient on its own:

1. `gemini-4-hydrogen` supports **implicit caching only** — there is no explicit cache
   handle to create on the strong model.
2. The implicit cache needs a **shared prefix of at least 4,096 tokens**, and a response
   schema **cannot be cached** at all.
3. **The shared prefix across documents is zero tokens**, because the request puts the
   **page image first and the prompt text second**. The provider's own guidance for a
   single image with text is that ordering, and it is kept — so the very first token of
   every request differs, and no prefix cache can engage no matter how long the prompt
   gets.

Point 3 is the decisive one and it is a genuine trade-off rather than an oversight: the
ordering that the provider recommends for accuracy is the ordering that makes prefix
caching structurally impossible. Moving the prompt first, or into a `systemInstruction`,
would create a cacheable prefix — and would change the thing being measured in the same
commit as the thing being optimised, which is the bundled intervention this whole table
is built to avoid. If caching is ever worth a row, it gets its own row.

So `cachedTokens` is recorded on every call and its expected value on this workload is
zero. Reporting a caching _win_ here would have required either a prompt padded to clear
the threshold or a cache that never engaged being described as though it had.

Note also that `promptTokenCount` from this provider is **cache-inclusive** and
`cachedContentTokenCount` is **omitted entirely when it is zero** — so a naive cost
calculation that reads the two fields independently double-counts. The cost model reads
them as the provider defines them.

**Escalation breakeven.** v3 calls the cheap model first and escalates to the strong
model when any model-free check fails, so an escalated document is billed twice. The
breakeven escalation rate is `(strong − cheap) / strong`:

| Token side | Cheap ($/M) | Strong ($/M) | Breakeven escalation rate |
| ---------- | ----------- | ------------ | ------------------------- |
| input      | 0.30        | 1.50         | 80.0%                     |
| output     | 2.50        | 7.50         | 66.7%                     |

Routing therefore pays until roughly **two documents in three** escalate, depending on
the output share of the bill — which is a much higher tolerance than intuition suggests,
and is the reason the routing row is worth measuring rather than assuming. The measured
rate goes in the table's escalation column when the row is run.

**Thinking tokens are the variable that moves this bill**, and they are invisible in the
output. They bill at the **output** rate and are **additive** to `candidatesTokenCount`
rather than contained in it, and `maxOutputTokens` is shared between thinking and
output — so a call can hit the ceiling mid-reasoning and return _empty_ output that
reads exactly like a parse failure. The run record keeps `thinkingTokens`, `finishReason`
and a distinct `truncated` outcome so those two are never collapsed.

## Prices, as of a date, from one provider

**Every number in this repository is one provider's model on one date.** Nothing here
generalises to another vendor, another model, or next month, and the profile is frozen
and hashed into every run so a number can never be silently re-attributed.

|                       |                                                                 |
| --------------------- | --------------------------------------------------------------- |
| Provider              | Google Gemini Developer API, `generateContent`, pinned `v1beta` |
| Strong model          | `gemini-4-hydrogen` — $1.50 / $7.50 per M input / output        |
| Cheap model           | `gemini-3.5-flash-lite` — $0.30 / $2.50 per M input / output    |
| Thinking level        | `LOW` — the only level **both** models accept                   |
| Media resolution      | `MEDIA_RESOLUTION_HIGH`                                         |
| Prices effective from | **2026-11-16**                                                  |
| Profile read on       | **2026-11-16**                                                  |
| Profile hash          | `1ccfacf4c40da5f…`                                              |

The date is an **observation** date, not a change date: the provider publishes no
last-updated stamp on its model or pricing pages, so this records when the pages were
read. That distinction is in the profile itself as `dateCaveat`.

Three more pins that change what the numbers mean:

- **`thinkingLevel: LOW` on both models.** Letting each model run at its own default
  would change the model _and_ the thinking floor in one step — the bundled-intervention
  problem recurring inside the routing design.
- **No sampling parameters.** This surface does not accept them; they are silently
  ignored, unsupported, or an error depending on the parameter. The profile records
  `samplingParams: "none"` rather than passing a temperature that does nothing.
- **`seed` is recorded but is not a reproducibility guarantee.** The provider documents
  it as best-effort. It is in every call record so a run can be described, not so a run
  can be promised.

## The regression gate

CI blocks a merge on a measured regression, and the policy is stated rather than tuned
until it stops complaining.

**Four gated metrics**, paired per document against the baseline run: field accuracy,
hallucination rate, omission rate, cost per document. Localisation, the per-field table
and every slice are reported on every run and read by a human, but are **not** gated —
adding them would buy no protection and would cost a spurious trip every few pull
requests.

**Multiplicity is corrected, because four tests at α=0.05 is an 18.5% family-wise error
rate** — roughly one false alarm every five clean pull requests, which is exactly how a
gate gets disabled. Correction is **Holm step-down**, not plain Bonferroni: uniformly
more powerful, no extra assumptions. Family-wise error rate is held at α=0.05 and is
printed in the report rather than left implicit.

**Significance is not the threshold.** A build blocks only when a regression is both
significant after correction **and** larger than the minimum detectable effect derived
from the variance pilot. The MDE comes **only** from the pilot:

- Deriving it from the observed differences collapses it to zero on noiseless data, and
  the build then fails on a rounding difference.
- Using one variance estimate for all four metrics puts the cost threshold at roughly
  three cents per document — wide enough to wave a doubling of the bill straight
  through. A threshold has to carry the units of the thing it is thresholding, so the
  pilot produces a **separate variance estimate per metric**.
- **With no pilot the gate is advisory and does not block.** It still reports
  significance. Inventing a threshold so the gate has something to compare against is
  worse than admitting the run cannot resolve the effect.

The pilot also decomposes variance into within-document and between-document components
and reports the ICC, which is what turns "we should run more documents" into a number:
`requiredDocuments` for a target half-width.

```
pnpm evals:pilot      # variance components, ICC, per-metric MDE, requiredDocuments
pnpm evals:gate       # paired bootstrap + exact-binomial McNemar + Holm
```

### What CI actually runs, and what it does not

Two workflows, split on whether they can spend money.

`ci.yml` needs **no secret**, so it runs on a fork pull request: typecheck, lint,
format, the test suite with the network disabled, a full re-derivation of all 200 corpus
images against the committed hashes, and the build. It installs Chromium and Noto fonts
rather than skipping the glyph-coverage test — a test that skips when its dependency is
missing tests the opposite of what it claims, and an Arabic page rendered in tofu boxes
produces valid PNGs, a clean pass and a near-zero Arabic column blamed on the model.

`evals.yml` needs the credential, so **it does not run on fork pull requests.** That is
a real gap in the protection and is stated rather than papered over: the alternative is
`pull_request_target`, which on a public repository runs the base repository's secrets
against a fork's code, and that is a credential-exfiltration primitive rather than a
convenience. Inside the workflow, a pull request gets a reduced **40-document smoke
eval** and only `main` and tags get the full sweep. A 40-document run is **not a
publishable row** — the CLI prints a warning saying so, and the provenance header
records `n`, so a smoke number cannot be mistaken for a table entry.

## The judge, and what a judge number has to carry

86 of the 200 documents carry free-text narration rather than a closed purpose code.
Free text cannot be scored by exact match, so a second model scores it — and the
question of whether that model can be trusted to is itself a measurement.

**Raw percent agreement alone is the known antipattern.** A judge that passes everything
agrees with a human who passes 80 of 100 on 80% of items, and its chance-corrected
agreement is exactly zero. So the judge page and the evidence file cannot render raw
agreement without, beside it:

- the **base rate** — the share the human actually passed;
- **Cohen's κ and Gwet's AC1**, each with an interval, and a stated reason for which one
  is the headline (κ is unstable at an extreme base rate; AC1 is not);
- **n**, which is the free-text subset only — ~86 items, so the interval on κ is
  plausibly ±0.15 and is printed, not smoothed;
- the **intra-rater ceiling**: the same annotator re-labelling a subset after a gap of at
  least a week. Without it, "the judge is wrong" and "the task is ambiguous" are
  indistinguishable — 0.72 against a ceiling of 0.75 is a judge doing about as well as
  the task allows, and the same 0.72 against a ceiling of 0.95 is a judge with a real
  problem. The gap in days is recorded so a same-day relabel, which measures memory
  rather than ambiguity, is visible.

**The judge runs on synthetic documents only, and the holdout gets no judge column.**
Narration is precisely where privacy-sensitive content lives on a real receipt. The
synthetic narration is ours and carries nothing.

**The judge is versioned as a ruler.** Its model, prompt and rubric are hashed together
into every result, and agreement is recomputed whenever any of the three moves. An
agreement figure measured under one rubric does not transfer to another. Its cost is
counted in the published total, and verdicts that are unusable are reported as unusable
rather than folded into `fail`.

The purpose-code half is deliberately **not** sent to the judge: it is a closed token
scored by exact match, and including it would inflate agreement with items no judge
could get wrong.

```
pnpm evals:judge -- --version=v2    # needs a credential and a human annotator
```

## The corpus

200 documents, **generated from labels** rather than labelled after the fact. That
inversion is the reason ground truth is exact and free — including every bounding box,
because the renderer knows where it put everything.

| Axis       | Distribution                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Language   | 105 English / 95 Arabic                                                                                                              |
| Templates  | 8 — slip, statement, boxed, mobile × ar/en                                                                                           |
| Difficulty | 43 clean · 71 light · 55 moderate · 31 heavy                                                                                         |
| Digits     | 147 Western · 53 Arabic-Indic                                                                                                        |
| Dates      | 40 ISO · 59 dmy-slash · 30 English month name · 22 Arabic month name · 16 Hijri-Arabic · 13 dmy-dot · 11 Hijri-numeric · 9 mdy-slash |
| Currency   | 92 SAR · 32 AED · 21 EUR · 19 USD · 14 JPY · 12 KWD · 10 GBP                                                                         |
| Narration  | 114 purpose code · 86 free text                                                                                                      |

Seed `20261116`; corpus hash `e87d29d7f1520…`; spec hash `f2df6d6ca2ca3…`. **The
degradation distribution was frozen before any baseline ran**, which is the only way the
difficulty tags mean anything — a distribution adjusted after seeing results is a
distribution fitted to results.

A seed fixes the generated JSON. It does **not** fix the rendered pixels, which depend on
the Chromium build, the font binaries, HarfBuzz and fontconfig. Regeneration is therefore
pinned to a digest-pinned container image, with the host toolchain stamped into the
manifest, and a test asserts the committed hash manifest reproduces inside it. That test
is skipped on a developer machine unless the image has been pulled, because pulling it is
a ~2 GB download.

Rendering asserts **glyph coverage via CDP**, not just that fonts loaded: a selector that
matches nothing is a hard failure, so the probe cannot silently stop testing when a
template changes. An Arabic page rendered in tofu boxes is a corpus that measures
nothing, and it looks fine in a thumbnail.

**No production, client or real personal data is in this repository, and none ever will
be.** Every name, IBAN, account number, amount and narration string is generated. The
IBANs carry valid mod-97 checksums because the checksum is one of the four independent
verification signals — they are structurally valid and belong to no one.

```
pnpm corpus:verify                 # hashes every committed document and image
pnpm corpus:verify -- --in-container  # the digest-pinned reproduction
```

## The holdout

25 documents selected from the corpus by a fixed stratified seed, printed on ordinary
office paper and **photographed with a phone** — three lighting conditions (daylight,
indoor tungsten, single-side lamp with a visible shadow) and three angles (flat
overhead, ~15° off-axis, ~30° off-axis with the page allowed to curl). Not scanned: a
scan reproduces none of the defects that matter.

**Ground truth needs no labelling**, because the documents were generated from labels.
The ground truth for a photographed page is the same record the generator used. That is
the entire reason Phase 1 generates documents from labels instead of labelling
documents, and it is why a photographic holdout is affordable at all.

**It is never tuned against, and a test enforces it.** `never-tune.test.ts` walks the
import graph and fails the build if any prompt, version, normaliser or threshold module
can reach the holdout loader — it strips comments first, so a reference cannot hide in
one. A promise in a README is not a control.

```
pnpm holdout:print-sheet    # fixed-seed selection → print-ready PDF + manifest
pnpm holdout:verify         # filenames against the manifest; no stray documents
```

## Why the schema arrives sanitised, and the canary

The provider **silently strips** unsupported JSON Schema keywords rather than rejecting
them. A 200 response is therefore not evidence that constrained decoding ran, and a
grammar that was quietly discarded looks identical to one that was honoured.

So the wire schema is built by an explicit allowlist of supported keywords, checked
against a byte budget, and carries a **canary field** whose value is drawn from a
closed two-element enum. If the response comes back without the canary set to one of
those two values, the grammar did not run — and that is recorded per call as
`canary: null` rather than assumed away. The run detail page shows it per call.

## Architecture, and why

```
packages/schema    zod schemas, FIELD_SPEC, normalisation chains, money, IBAN,
                   Umm al-Qura dates, the frozen provider profile — one dependency
packages/harness   generator, provider client, versions, scorer, statistics,
                   gate, judge, holdout, CLIs
packages/api       Fastify + tRPC, Drizzle/Postgres, presigned object storage
packages/worker    BullMQ consumer; persists every call record
packages/web       React + Vite dashboard over the committed evidence files
```

**Why tRPC.** The dashboard and the API are one repository and ship together, so the
contract between them is better enforced by the compiler than by a generated client that
can be stale. A change to a procedure's input becomes a type error in
`packages/web/src/lib/trpc.ts` rather than a runtime surprise in a browser. It is
deliberately **not** the public ingestion path: document bytes go straight to object
storage via a presigned PUT with a server-generated key, so the binary never passes
through the API at all. tRPC carries the control plane — enqueue, poll, fetch a result —
which is exactly the shape it is good at. An external consumer who wants a stable HTTP
contract should get an OpenAPI surface, and that is a different endpoint, not this one.

**Why BullMQ.** Extraction is seconds-long, costs money, retries, and escalates to a
second model — so it cannot run inside a request. The properties that decided it:
**the job ID is the primary key**, so a double-submit is idempotent rather than billed
twice; attempts are bounded and an exhausted job **dead-letters** instead of looping; and
every attempt persists its own call record — tokens, thinking tokens, finish reason,
cost, canary — because a cost column that cannot see the retries is wrong by exactly the
amount that matters. Postgres is already in the stack, so Redis is the only thing added,
and it earns its place by being the thing that makes a retry observable.

**Why the dashboard reads committed JSON.** Every eval page loads
`docs/evidence/*.json` directly. The numbers are visible with no service, no database
and no credential running — which is also what makes them checkable by someone who has
only cloned the repository.

**A bare number does not compile.** The `Stat` component's props are a union: either
pass `interval`, or pass `intervalOmitted` with the reason there is none. Passing
neither is a type error, so forgetting an interval is not a thing that can happen
quietly. And `intervalOmitted` is **rendered** — the page shows `no interval — a
recorded duration` in the slot an interval would occupy, so the escape hatch costs a
visible line of prose every time it is used. That is what keeps it from becoming the
default. 4 of the 21 statistics on the dashboard carry a real interval; the other 17
each say on the page why they do not.

## Reproducing every number

One command per published figure. Nothing in the table is produced by a path not
listed here.

| Figure                                      | Command                                  |
| ------------------------------------------- | ---------------------------------------- |
| Majority-class row, interval, error classes | `pnpm evals:baseline`                    |
| Any version row, synthetic                  | `pnpm evals -- --version=v0\|v1\|v2\|v3` |
| Variance components, ICC, per-metric MDE    | `pnpm evals:pilot`                       |
| Gate decision, Holm-corrected               | `pnpm evals:gate`                        |
| Judge agreement, κ, AC1, ceiling            | `pnpm evals:judge -- --version=v2`       |
| Corpus hashes                               | `pnpm corpus:verify`                     |
| Corpus pixel reproduction                   | `pnpm corpus:verify -- --in-container`   |
| Holdout selection + print sheet             | `pnpm holdout:print-sheet`               |
| Holdout photograph check                    | `pnpm holdout:verify`                    |
| Everything else asserted here               | `pnpm test`                              |

### Setup

```bash
pnpm install
docker compose -f infra/docker-compose.yml up -d    # postgres 5460, redis 6390, minio 9100
pnpm build
pnpm --filter @qiyas/api db:migrate
```

The model rows additionally need a billing-enabled `GEMINI_API_KEY` in `.env` at the
repository root. Nothing outside `packages/harness` reads it. The harness refuses to
construct a provider client at all when `QIYAS_NO_NETWORK` is set — which the test run
sets unconditionally, so no test can reach the network by accident — and it aborts a run
that would exceed `QIYAS_SPEND_CEILING_USD` (default **$5**). The ceiling lives inside
the harness rather than in a runbook, because the provider's own rolling ten-minute
spend cap surfaces as a `429` that is indistinguishable from an ordinary rate limit.

## What is not run yet

Three cells in the table are empty. Each is empty for a stated reason, with the work
that fills it already built and tested.

**No `GEMINI_API_KEY`.** Blocks v0–v3, the judge and the variance pilot. Needs a
billing-enabled key — note that on this API, enabling billing **permanently destroys
that project's free tier**, so use a project you are willing to make paid. Also check
the usage tier: the provider's rolling ten-minute spend cap is $10 on Tier 1 and $200
above it, and on Tier 1 a 200-document sweep will throttle, which makes wall-clock
throughput figures incomparable across tiers.

**The holdout is unphotographed.** `pnpm holdout:print-sheet` selects the 25 documents
by a fixed seed and writes the print sheet; the rest is a printer, a phone, three
lighting conditions and three angles, named `<documentId>__<lighting>__<angle>.jpg`.
Ground truth needs no labelling. Full instructions are in
[docs/holdout.md](docs/holdout.md).

**The judge has no human annotator.** The worksheet generator, the agreement
mathematics and the annotation loader are built; what is missing is a person labelling
~86 items `PASS`/`FAIL` — and then re-labelling at least 30 of them **after a week**,
without looking at the first pass, for the intra-rater ceiling. The judge's own verdict
is deliberately absent from the worksheet: seeing it anchors the annotator, and
agreement measured against an anchored annotator is agreement with the judge's opinion
reflected back. Full instructions are in [docs/judge.md](docs/judge.md).

**Corpus pixel reproduction is asserted in CI but has not been observed green here.**
The container image pull failed in this environment, twice, on a transient registry
read. The committed corpus was generated on the host with its toolchain stamped into
the manifest, and the hashes verify — what has not been demonstrated locally is that a
different machine reproduces the same pixels.

## What this is not

- **Not a benchmark.** 200 synthetic documents and 25 photographs from one generator,
  scored against one provider's two models on one day.
- **Not a claim that the ranking transfers.** Every intervention here was measured
  against this corpus. A different document mix would reorder the rows, and the honest
  version of that sentence is in every evidence file as the profile hash.
- **Not finished.** See above. Each gap is a named blocker with instructions rather
  than an omission.
