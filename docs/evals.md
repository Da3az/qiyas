# How the numbers are measured

Every figure this project publishes, how it is computed, and — the part that usually
goes missing — what it does not capture.

## Accuracy

```
score(doc) = Σ_f w_f · s_f / Σ_f w_f
accuracy   = mean over documents of score(doc)
```

Three choices in that formula each move the number, so each is stated rather than
inherited.

**The document is the unit, not the field.** Averaging over documents matches the
independent unit used for the confidence interval. A micro average over every field
comparison in the run would weight documents by how many optional fields they happen to
print, and would make the interval inconsistent with the point estimate it accompanies.

**Fields are weighted.** An unweighted micro average is the least defensible default: it
says a sender account number matters exactly as much as the transfer amount. The weights
live in `FIELD_SPEC` — amount 3, beneficiary IBAN 3, reference 2, value date 2, currency
2, beneficiary name 2, fees 2, total debited 2, the rest 1, totalling 23 — and they are
hashed into every run.

**A correctly-predicted null counts as correct, and stays in the denominator.** Dropping
absent-and-correctly-absent fields would reward a model for answering null to everything,
because that shrinks the denominator instead of earning a point. A test asserts a
prediction of all-nulls scores zero.

Two secondary figures are computed for comparison and reported in every evidence file:
the same mean with every field weighted 1, and a micro average over all comparisons.
The gap between the headline and the micro figure is itself informative about how uneven
the corpus is.

### What it does not capture

- **Whether the extraction is usable.** A document at 85% has roughly two fields wrong,
  and _which_ two decides whether the result is fine or worthless. The per-field table
  and the error classes are where that lives, not the headline.
- **Partial credit within a field.** An amount is right or it is wrong. A near-miss on a
  seven-digit figure scores the same as a wild one — which is deliberate for money, and
  is why names are the only fields with a tolerance.
- **Anything about the free-text narration beyond the judge subset.** See below.

## Four error classes, not two

| Class                    | Meaning                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------- |
| `wrong`                  | ground truth present, prediction present, no match, prediction does not read clean |
| `plausible_substitution` | the same, but the prediction _would survive review_                                |
| `fabricated`             | the field is absent from the source and the model returned a value                 |
| `omitted`                | ground truth present, model returned null                                          |

**The plausible-substitution class is the one most often missing, and the one that
matters most here.** The characteristic failure of an instruction-tuned model reading an
unclear figure is drifting to the more probable form, so the output reads clean and the
error is invisible without the source page. It is defined operationally, not gestured at:

- a numeric answer with the same digit count differing in one position, or a
  transposition of two adjacent digits
- a wrong date that is nonetheless a real date
- **a wrong IBAN whose mod-97 checksum passes** — the worst case, because it survives
  every check short of comparing it with the source

That last one is the strongest single argument for the arithmetic cross-checks, and it
is not hypothetical: the majority-class baseline's plausible-substitution rate is 20.5%,
entirely because the modal IBAN is a real IBAN belonging to the wrong account.

**A fabrication is only counted on a field that can legitimately be absent.** On a field
printed on every document a wrong answer is a misread; counting it as a hallucination
would fill that column with ordinary errors. The fabrication surface is the four
sometimes-absent fields plus fee-array membership.

### What it does not capture

- **Why** a value is wrong. A misread digit and a confidently invented one land in the
  same class unless the shape happens to distinguish them.
- A plausible substitution on a field with no verifiable structure — a name, a narration
  — is indistinguishable from an implausible one, so the class under-counts there.

## Localisation

Scored separately from value, by IoU against the generator's bounding boxes, with a
per-field threshold (0.5 generally, 0.4 for the multi-line narration block, 0.3 for the
small currency code). A right value in the wrong place is a distinct failure from a
wrong value, and conflating them hides which one a system has.

**The axis order is checked, not assumed.** The provider documents that detection
coordinates are normalised to 0–1000. It does not document the order of the four
numbers; `[ymin, xmin, ymax, xmax]` is only what its cookbook examples use. So the
prompt states the convention explicitly, _and_ every IoU is also computed under the
transposed reading. If the transposed mean is systematically higher across a run, the
run is flagged rather than published — which is cheaper than discovering it later as an
unexplained localisation floor.

### What it does not capture

- **Reading order or structure.** A box around the right value says nothing about
  whether the model understood the table it sat in.
- **Rotation.** Localisation is not scored on the rotation sweep at all: rotation
  expands the canvas and moves every box, so a comparison there would measure our
  coordinate arithmetic rather than the model.

## Variance, and why the interval is wide

**The independent unit is the document.** Not the field, and not the repeat.

1. Repeating one document N times estimates only _within-document_ variance. It cannot
   reduce _between-document_ variance, which dominates the published figure — so "we ran
   it ten times" is not a confidence interval. A test asserts that ten repeats of ten
   documents produce the identical interval to one pass over the same ten.
2. Fields within a document are strongly correlated: one bad scan fails all of them at
   once. Treating N × documents × fields scores as independent gives a wildly optimistic
   interval.
3. N cannot be chosen without a variance estimate, which is why there is a pilot.

So every interval is a **cluster bootstrap resampling documents**, 10,000 resamples,
with each drawn document's repeats travelling with it. The resampling uses the project's
own pinned generator, so a published interval is reproducible even though the model's
outputs are not — the provider says its seed is best-effort.

### The naive interval, published alongside

Every evidence file also carries the interval you get by pretending each field
comparison is independent. It exists **only** so the gap can be shown.

An honest caveat about that gap: its _direction_ depends on the data. On the
majority-class baseline the cluster bootstrap gives ±0.9 points and the naive binomial
gives ±1.2, so the naive one is wider — because the baseline is uniformly bad and its
per-document scores barely vary. The claim is not that the naive interval is always
narrower. The claim is that it is **not an interval for this estimator**: it shrinks by
the square root of the fields-per-document for free, without a single extra document
being measured, and on a run with real between-document spread that is exactly the
direction that misleads.

### The pilot

Before a figure is published with a chosen N, a pilot of ~30 documents × 10 repeats
estimates within-document variance, between-document variance, and the intra-document
correlation. `requiredDocuments()` then solves

```
1.96 · √(between/N + within/(N·R)) ≤ h
```

for N. As R grows the second term vanishes and N is governed entirely by
between-document variance — the formal statement of why repeats cannot buy a tighter
interval past a handful.

### What it does not capture

- **Provider-side drift.** The interval covers sampling variation across documents. It
  does not cover the model changing underneath a pinned id, which no interval can.
- **Corpus-selection uncertainty.** Every interval is conditional on _this_ corpus. A
  different 200 documents would give a different answer, and the holdout is the only
  thing here that speaks to that.

## Slices

Every metric is sliced by language, difficulty, digit script, date style, narration mode,
currency and template — 33 slice figures on the baseline run. Each carries its own n and
its own interval, and slices under 25 documents are marked `underpowered`.

**Slices are reported, never gated.** Gating four metrics across two languages and five
tags is about 35 simultaneous tests, which at a 5% level means one or two spurious trips
per pull request forever with no bug present. See `docs/ci-gate.md`.

### Where differences are too small to resolve

At 200 documents the overall interval is a few points wide, and a per-language slice at
n ≈ 100 is wider still. Concretely, on the baseline run the Arabic slice is 10.4% ± 1.3
and the English slice 9.7% ± 1.3 — **those intervals overlap substantially, and the
difference between them is not a finding.** The same will be true of most slice-to-slice
comparisons at this corpus size.

What the corpus _can_ resolve is a version-to-version difference on the same documents,
because that comparison is paired and pairing removes between-document variance
entirely. That is why the regression gate is paired and the slice table is not.

## Latency and cost

**Latency is published with its concurrency level**, because without it the figure
measures nothing in particular: a serial run measures the model, a concurrent run
measures the model plus our own queueing and rate-limit backoff. Two series are kept:

- **per-request model latency**, excluding our backoff, with calls that followed a 429
  excluded entirely — that is the one the table publishes
- **harness wall-clock throughput** in documents per minute at the recorded concurrency

A timeout is its own outcome class, not a slow success and not a failure to parse. The
abort is client-side: it stops us reading the response, it does not cancel generation,
and it does not stop the billing.

**Cost is computed from recorded tokens, never estimated.** Two accounting details each
change the number: `promptTokenCount` already includes cached tokens, so billable
uncached input subtracts rather than adds them; and `thoughtsTokenCount` is additive to
`candidatesTokenCount` rather than contained in it, and bills at the output rate.

### What it does not capture

- **Cost of a failed call.** It is counted — tokens were billed — but a reader comparing
  cost per _successful_ document should divide by the success rate themselves.
- **Our own compute.** Rendering, scoring and bootstrapping cost nothing in the table.
- **Price changes.** The cost column is stamped with the price row it used and the date
  the price table was read. The provider publishes no last-updated stamp on its pricing
  page, so that can only ever be an observation date.

## Call outcomes

Finish reasons are classified, never lumped. The distinction that matters most is
**truncation versus parse failure**: `maxOutputTokens` is a ceiling shared between
thinking and output, so hitting it mid-reasoning returns _empty output_ that looks
exactly like unparseable JSON. Misattributing it would corrupt parse-failure rate — the
one metric v1 drives to zero by construction — and so would quietly destroy the thing v1
exists to demonstrate.

`STOP` is treated as necessary but not sufficient: `STOP` with an empty candidate is
reproduced provider behaviour, and is recorded as `empty`, not as success.

### The constrained-decoding canary

A 200 response is not evidence that the grammar ran. Several schema keywords are
silently stripped during request normalisation rather than rejected, and only explicit
`enum` arrays genuinely constrain generation. So from v1 onward the wire schema carries
a field whose two permitted values appear nowhere in the prompt or the corpus.
Constrained decoding guarantees one of them comes back. **A run where it does not is
recorded as `canaryFailures` and its accuracy figures are not accuracy figures for a
constrained generation.**

## The majority-class baseline

The control row: a predictor that never looks at the document. It scores **10.0% ± 0.9**
weighted field accuracy on this corpus, for zero model calls.

Publishing a model's accuracy without this figure lets a reader assume the floor is
zero. It is not — and where the free points come from is the interesting part. The
currency is right 46% of the time because SAR is a plurality by design. The sender and
beneficiary account fields score 23–25% purely by answering "not printed", because the
mode of a sometimes-absent field with otherwise unique values is null. The fee fields
score because fee values come from a small discrete menu.

Two results from that row are worth more than its headline:

- **Localisation is 2.4%.** The per-field median box is the strongest document-blind
  guess available and it still fails, so that metric is not free.
- **The baseline's hallucination rate is 0%** — it never fabricates, because the mode of
  a mostly-absent field is null. Any model row with a non-zero hallucination rate is
  therefore strictly worse on that column than doing nothing at all.

It is fitted on the same corpus it is scored against, deliberately, which makes it
optimistically biased. An upper bound is what is wanted: the claim is that no
document-blind predictor does better. And it is scored through the same comparators and
the same normaliser as every model row — scoring the control more leniently would be the
easiest possible way to make everything else look good.

## Ambiguous dates — a known, bounded, signed defect in this scorer

An all-numeric date does not identify its field order from the string alone. The
corpus prints three such styles — `dmy-slash`, `mdy-slash`, `dmy-dot` — listed in
`AMBIGUOUS_DATE_STYLES`.

**81 of 200** documents use one of them. On **27** the day is 12 or less and differs
from the month, so the printed string is a valid date under either reading:
`doc-0000` prints `04/12/2026` and means 12 April 2026.

The prompt asks for the date **exactly as printed**. That is deliberate — resolving the
calendar inside the model's own decoding puts the conversion somewhere nobody can
inspect, and the whole point of the locale intervention is that the conversion is a
named, separately testable step. So the model transcribes the string and the resolution
happens afterwards, in `parseDateLocale`, which applies one fixed `dmy` convention.

On the 24 `dmy-*` documents that convention matches what was printed and the field
scores correct. On the **3 `mdy-slash`** documents it does not, and a perfectly correct
transcription is scored wrong regardless of which model produced it:
`doc-0000`, `doc-0057`, `doc-0120`.

**Size of the defect.** `valueDate` carries weight 2 of 23, so the ceiling is
`3/200 × 2/23 = 0.13 points` of weighted field accuracy — an order of magnitude inside
the ±0.92 half-width on the figure it sits in. Reading the headline could not have
surfaced it. It was found by enumerating the corpus, which is the argument for
enumerating the corpus.

**Why it is not fixed.** Both available fixes are worse than the defect:

1. _Pass the generator's declared field order into the scorer._ The scorer would grade
   using information that is not on the page and that the production service would not
   have either. The number would rise and mean less.
2. _Exclude the 27 reversible documents._ That narrows the corpus to the cases the
   scorer already handles, which is marking your own work.

In production the order comes from a per-tenant locale setting — a configuration input,
not something recoverable from pixels. The corpus prints one date per document, so
there is no second date to cross-check against.

The counts, the three document ids, the 0.13-point bound and both directions of the
comparison are pinned in `packages/harness/src/scoring/ambiguous-dates.test.ts`, so the
defect cannot drift without failing the build.

## Reproducing

```bash
pnpm corpus:verify      # the corpus reproduces
pnpm evals:baseline     # the control row, no credential needed
pnpm evals -- --version=v0   # one model-call row
```

Every run writes a file to `docs/evidence/` with a provenance header recording the
profile, corpus, prompt and schema hashes, N, repeats, concurrency, the price as-of date
and the price row used, and the Node, SDK and ICU versions. A number without that header
is not publishable, because it cannot be reconstructed.

Reproduction commands have a shelf life. A model id can be retired, a price takes effect
on a published future date, and an ICU upgrade moves every Hijri date in the corpus. The
header records what was true when the numbers were taken rather than implying they can
be replayed forever.
