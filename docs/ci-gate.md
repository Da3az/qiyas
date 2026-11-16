# The regression gate

What blocks a merge, what merely gets reported, and the statistics behind both.

## Paired, not a floor

The gate compares a candidate run against a stored baseline **document by document**, on
the same fixed corpus, with a paired bootstrap.

Pairing eliminates between-document variance entirely: the same document is on both
sides, so whatever makes it hard cancels. At the same N and the same spend this gives
several times the statistical power of comparing two independent intervals.

A floor on an absolute metric — "fail if accuracy drops below 0.85" — is the weakest
possible test. Set it near the current value and it trips on ordinary run-to-run
variation; set it low enough not to, and it catches nothing worth catching. It also
cannot distinguish "this change made things worse" from "this run happened to draw a
harder day on the provider's side", which is the only question a gate should be asking.

A `corpusHash` mismatch between the two runs is flagged prominently: a paired comparison
across different corpora is not a comparison, because the documents on the two sides are
not the same documents.

## Four metrics gated, thirty-odd slices reported

**Gated:**

| metric             | direction        |
| ------------------ | ---------------- |
| field accuracy     | higher is better |
| hallucination rate | lower is better  |
| omission rate      | lower is better  |
| cost per document  | lower is better  |

**Not gated, but reported on every run:** localisation accuracy, the per-field table,
and every slice — language, difficulty, digit script, date style, narration mode,
currency, template. That is 33 slice figures on the current corpus.

The arithmetic matters here. Gating four metrics across two languages and five
difficulty tags would be roughly **35 simultaneous tests**. At a 5% level the chance of
at least one spurious trip is

```
1 − 0.95^35 ≈ 0.83
```

— so a correct, unchanged system would fail the gate on **more than four pull requests
in five**, forever, with no bug present. That is not a cautious gate; it is a broken one,
and within a month everybody would be re-running CI until it went green, which is a gate
that catches nothing at all.

## Multiplicity correction

Even four tests at an uncorrected 5% carry a family-wise error rate of
`1 − 0.95⁴ ≈ 18.5%`.

The gate applies a **Holm–Bonferroni step-down correction** across the four, so the
family-wise error rate is controlled at **α = 0.05**. Holm rather than plain Bonferroni
because it is uniformly more powerful at the same family-wise rate — there is no reason
to take the weaker option.

Step-down means that once a test fails to reject, every larger p-value is accepted too.
Testing each p-value independently against its own level would not control the
family-wise rate, which is the whole point.

**The policy in one sentence, which is also what the pull-request comment prints:** four
metrics are gated at Holm-corrected α with a family-wise error rate of 0.05, and about
thirty slice figures are reported ungated.

## Significance is necessary but not sufficient

A statistically certain regression of a tenth of a point should not fail a build.

So a metric blocks only when the regression is **both**:

1. significant after the Holm correction, **and**
2. larger than the **minimum detectable effect** for that metric at this run's N.

The minimum detectable effect is `1.96 · sd / √n`, where `sd` comes from the **pilot's**
variance estimate — a measurement, not a number chosen by feel.

Two things about that threshold were got wrong on the first attempt and are worth
recording:

**It must not be derived from the comparison being judged.** Falling back to the spread
of the observed differences looks reasonable and fails in both directions at once. A
noisy metric sets itself a bar it can always clear. A _noiseless_ one — every document
regressing by exactly the same hair — sets itself a bar of zero and fails the build on a
rounding difference.

**It must carry the units of its metric.** Accuracy is a proportion and cost is in
dollars. A single pilot estimate shared across all four put the cost threshold at roughly
three cents per document, wide enough to wave through a doubling of the bill. The pilot
therefore produces one estimate per gated metric.

**Without a pilot, the gate does not block.** It reports significance and says so
loudly. There is no honest threshold available, and inventing one would be exactly the
"chosen by feel" failure this section exists to avoid.

## Where the thresholds come from

```bash
pnpm evals:pilot --version=v2
```

~30 documents × 10 repeats. The repeats estimate within-document variance; the spread
across documents, with the within component removed, estimates between-document
variance. Those two numbers set both the sample size for a published row and the gate's
threshold.

The pilot also reports the **intra-document correlation**. When it is high — repeats
telling you little that is new — the only lever on the interval is more documents, and
the pilot says so in as many words.

## McNemar, reported alongside

The gate also computes **McNemar's test on per-field agreement**: of the fields where the
two versions disagree, how many did the baseline get right and the candidate not, and how
many the other way.

It answers a different question from the bootstrap — whether the _set_ of fields each
version gets right has shifted, rather than whether the average moved — and it is
reported rather than gated. It uses the **exact binomial** form, not the chi-square
approximation, because a gate lives in the small-discordant-count regime where the
approximation is unreliable and the exact test costs nothing.

Only discordant pairs carry information: a field both versions got right says nothing
about which is better. That is another way of saying the same thing pairing says.

## When the gate trips

**If a trip looks spurious, that is a statistics bug. Fix the statistics. Never silently
loosen the threshold.**

A threshold loosened once to unblock a merge is a threshold that no longer means
anything, and nobody will remember why it is where it is. The failure modes to check
first, in order:

1. Did the corpus change? A different `corpusHash` makes the comparison meaningless.
2. Was the baseline run under a different provider profile? The profile hash is in both
   provenance headers.
3. Is the pilot stale? A model change moves the variance, and a threshold from an old
   pilot is a threshold for a different system.
4. Only then: is the regression real?

## Cost tiering

Running 200 documents on every pull request is not affordable, so the gate is tiered:

| trigger        | scope                                            |
| -------------- | ------------------------------------------------ |
| pull request   | smoke eval, a fixed subset                       |
| push to `main` | full sweep, gated                                |
| tag            | full sweep, gated, published to `docs/evidence/` |

Two provider-side details shape this:

**A rolling ten-minute spend cap** applies independently of requests-per-minute and
tokens-per-minute, and surfaces as a `429 RESOURCE_EXHAUSTED` — the same code as ordinary
throttling. It may bind before the throughput limits do while every quota dashboard still
shows spare capacity. The harness classifies it as rate-limited and backs off, and
records that the call was retried so its latency stays out of the published series.

**Batch job creation is not idempotent.** The provider's own documentation says so: send
the same creation request twice and two jobs run, and both are billed. A retried CI step
would therefore duplicate a paid job, so any batch path must carry a client-side dedupe
key. There is no idempotency mechanism to lean on.

**If a sweep is ever run on discounted batch pricing, the headline table still publishes
synchronous prices**, with the arrangement stated. The production path is synchronous;
batch prices would understate what the service actually costs to run.

## The workflow only runs on same-repository branches

Fork pull requests cannot access secrets, so an eval job triggered by one would fail with
a missing credential, or — worse — appear to pass having measured nothing.

The eval workflow is therefore guarded to same-repository branches, and
**`pull_request_target` is never used**. That trigger runs with the base repository's
secrets against a fork's code, which on a public repository is a credential-exfiltration
primitive, not a convenience.

The consequence is a limit the README has to state honestly: **evals do not run on fork
pull requests.** The typecheck, lint, test and corpus-verification workflow does, because
it needs no secret at all.

## Results are posted and kept

The gate writes a markdown table as a pull-request comment, and every run's evidence file
is retained so the dashboard can show the history. The comment names the policy — gated
metrics, corrected α, ungated slices — on every run, because a reader should not have to
find this document to know what the green tick means.
