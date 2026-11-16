# The judge, and why it needs validating

A second model scoring the free-text narration — and the measurement of whether that
model can be trusted to do it.

## Scope: free text, synthetic only

**Free-text narration only.** The corpus generates narration in two modes, and the mix
is a declared, frozen parameter: 60% purpose codes, 40% free text. The purpose-code half
is a closed token scored by exact match; sending it to a judge would spend money to
re-derive what string equality already gives, and would inflate the judge's apparent
reliability with items no judge could possibly get wrong.

So **the judge's denominator is the free-text subset**, about 80 documents, and it is
reported with its own n and its own interval rather than folded into the headline
accuracy figure.

That bimodal design is why the judge is here at all. Real narration on a transfer receipt
is short and semi-closed, so a fully realistic generator would leave the judge scoring a
trivial fraction of the measurement and make it vestigial. Long free-form narration
everywhere would give the judge plenty to do and sacrifice realism. Bimodal keeps both,
at the cost of a smaller judge denominator — which is stated rather than hidden.

**Synthetic documents only. The holdout gets no judge column.** Narration is exactly
where privacy-sensitive content lives on a real document, so a project that routed
narration to a second model for scoring would be building the habit it should not have.
The synthetic narration is ours and carries nothing; keeping the judge there and saying
so is cheaper than explaining later why it was fine.

## Raw agreement alone is the antipattern

A judge that says "pass" on everything matches a human who also passes 80 of 100. Raw
agreement: **80%**. Chance-corrected agreement: **exactly zero**.

Published work repeatedly finds exact-match agreement overstating the chance-corrected
figure by tens of percentage points. In a project whose selling point is validating
measurement, a bare percentage would be the single most damaging line in the repository.

So three numbers are always reported together, and the code makes it awkward to report
one without the others:

- **raw agreement**, because it is what people expect
- **a chance-corrected statistic**, because raw agreement is not one
- **the label base rate**, because it is what makes the other two interpretable — and
  what makes an all-pass judge obvious at a glance

There is a test that constructs exactly the all-pass judge above and asserts kappa comes
out at zero.

## Which chance-corrected statistic

Both are computed; which one leads is decided by the data, not by preference.

**Cohen's kappa** estimates chance agreement from each rater's own marginal rate. That
is the source of its well-known weakness: under heavy label imbalance the
expected-agreement term approaches the observed one and kappa collapses toward zero even
when the raters agree on almost everything. The kappa paradox.

**Gwet's AC1** estimates chance agreement from the mean prevalence of the categories
instead, which makes it stable where kappa is not.

A pass/fail judgement on narration is very likely skewed — most extractions are fine —
so when the human's pass rate falls outside the middle of the range, **AC1 is the
headline and kappa is reported beside it with the caveat attached**. The report says
which it chose and why, in a sentence, on every run.

A test demonstrates the paradox concretely: 95 of 100 items agreed, almost all of them
"pass", and AC1 lands more than 0.2 above kappa.

## The interval, not a point estimate

**At small n the interval on kappa is wide, and a point estimate alone is close to
meaningless.** With 80 free-text items a kappa of 0.7 can easily carry an interval from
0.5 to 0.85 — and those are very different claims about whether the judge can be
trusted.

Every agreement figure is reported with a bootstrap interval over items. Resamples where
every rating is identical make the chance-corrected statistic undefined; those are
dropped rather than coerced to 0 or 1, and the count that survived is reported in the
method string, so the interval stays an interval on the statistic rather than on a
patched-up version of it.

## The intra-rater ceiling

With a single annotator there is no way to distinguish **"the judge is wrong"** from
**"the task is ambiguous"**.

So a subset is re-labelled after a gap and the annotator is measured against themselves.
That is the ceiling: the judge cannot meaningfully be expected to agree with the human
more than the human agrees with themselves.

A judge at 0.72 against a ceiling of 0.75 is doing about as well as the task allows. The
same 0.72 against a ceiling of 0.95 is a judge with a real problem. Without the ceiling
those two situations are indistinguishable, and the bare number invites the wrong one to
be assumed.

The gap between the two passes is recorded, so a same-day re-label is visible as one:
re-labelling immediately measures short-term memory rather than the task's ambiguity,
and would overstate the ceiling.

## Disaggregation

Pooled agreement hides disagreement concentrating on a subset. Agreement is reported per
language stratum as well as overall, with n for each — because a stratum of three items
resolves nothing and should look like it resolves nothing.

## Versioning: changing the judge changes the ruler

The judge's model, prompt and rubric are versioned together and hashed into every
result. **Agreement is recomputed whenever any of them moves.**

An agreement figure measured under one rubric does not transfer to another, and a judge
quietly re-prompted between two published rows would make those rows incomparable in a
way nothing in the table would show.

The rubric is deliberately narrow. The judge is not asked whether the extraction is
_good_; it is asked whether the extracted narration says the same thing as the printed
narration. A broader question produces a judgement nobody can audit, and makes agreement
with a human a measure of how similarly two parties interpret a vague instruction.

## Details that would otherwise bias the number

**The judge sends no page image.** It compares two strings. Handing it the document
would let it answer a different question from the one the human annotator was asked, and
any disagreement would then be an argument about the task rather than about the judge.

**The worksheet does not show the judge's verdict.** Showing it would anchor the
annotator, and agreement measured against an anchored annotator is agreement with the
judge's own opinion reflected back.

**An unusable answer is not a fail.** A reply that is neither PASS nor FAIL is recorded
as unusable and reported separately. Folding it into the fail bucket would make the judge
look stricter than it is and would hide a prompt that had stopped working.

**An unlabelled item is dropped, not defaulted.** A default is a label nobody chose, and
it would move the agreement figure in whichever direction the default happens to point.

**The judge's cost is counted in the published total.** It is part of what measuring this
system costs, not overhead to be excluded. The strong model judges, deliberately: using
the cheap model to judge the strong model's output would make the judge the weaker
instrument, and a disagreement would be as likely to be the judge's fault as the
extractor's.

## Running it

```bash
pnpm evals:judge --version=v2
```

Extracts the free-text subset, runs the judge, writes `docs/evidence/judge.json`, and
emits `packages/harness/judge/worksheet.csv`.

Then the human part:

1. Open the worksheet. Each row has the printed narration and the extracted narration.
2. Type `PASS` or `FAIL` in the `label` column, by the rubric in
   `packages/harness/src/judge/judge.ts`. The judge's answer is not shown.
3. Save it as `annotations.csv` in the same directory and re-run — the agreement report
   appears.
4. **After a gap of at least a week**, re-label a subset of at least 30 items without
   looking at the first pass, save it as `annotations-second-pass.csv`, and re-run with
   `--ceiling-gap-days=<n>`. That produces the ceiling.

The labelling is tracked in the README under "What is not run yet": along with the holdout
photography, it is the other part of this project a person has to do by hand.
