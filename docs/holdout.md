# The holdout set

25 documents from the corpus, **printed and photographed**. Real optics, real sensor
noise, real paper texture, real page curl, real keystone.

## Why photographs

Synthetic documents have a distribution gap against real ones, and a model can score
well on a generator's quirks while doing worse in the wild. The holdout exists to put a
number on that gap.

Photographs specifically, because of a limitation named in `docs/corpus.md`: the
degradation pipeline **cannot** simulate perspective, keystone or page curl. `affine`
takes a 2×2 matrix, so it manages rotation, scale and shear — all linear transforms.
Perspective needs a 3×3 projective transform, and page curl needs a non-planar warp.
Those are precisely the characteristic artifacts of photographing a document, so
photographing one is the only way to obtain that artifact class without pretending to
simulate it.

The content is synthetic, so there is no privacy question in photographing it.

### Why not the obvious alternatives

**Hand-made digital documents.** That is a second generator with one author. It would
bound template overfitting — mildly, since eight synthetic templates already do some of
that — but it would not touch the synthetic-to-real gap at all, because the output is
still a rendering. The one thing it is meant to measure is the one thing it cannot.

**A public document dataset.** Two problems. Research-only licences are common and are
hostile to a public repository, and essentially none of them cover bilingual Arabic
transfer receipts, which is the document type this project is about. A holdout from a
different document type measures a different question.

## Ground truth needs no labelling

This is the part that makes a real-world holdout affordable. The documents were
**generated from labels**, so the ground truth for a photographed document is the same
record the generator used. The human work is printing and photography; there is no
annotation step, and therefore no annotation error to account for.

That is the whole reason Phase 1 generates documents from labels rather than labelling
documents, and the holdout is where it pays off.

## What it bounds, and what it does not

**It bounds:**

- **Template overfitting** — whether the model's accuracy depends on the eight specific
  layouts the generator produces.
- **Degradation realism** — whether the synthetic degradation pipeline is a fair proxy
  for what a page actually looks like after being printed and photographed. This is the
  stronger of the two, because the artifact classes the pipeline cannot produce are
  exactly the ones a photograph has.

**It does not bound:**

- **Real-world layout diversity.** Every document here still came from one of eight
  templates written by one author. A receipt from an actual institution may put fields
  in places none of these do.
- **Real-world vocabulary.** Names, narration and institution names come from the same
  pools as the synthetic set. A real corpus contains spellings, abbreviations and
  formatting conventions that no pool anticipates.
- **Real-world content distribution.** Amounts, fee structures and currency mixes are
  the generator's, not a bank's.

So the holdout narrows the gap between synthetic and real; it does not close it. The
README says so beside the number.

## The interval is the point

At n ≈ 25, clustered by document, a proportion near the middle of the range carries a
95% interval of roughly **±13 points**. Several photographs of one document are still
one document — clustering on the photograph instead would make the figure look three
times more precise purely because someone took more pictures.

**The holdout column is always published with that interval.** Printing a holdout figure
to two significant figures beside a much tighter synthetic number is a comparison a
skeptic takes apart in one line, and rightly: the two numbers are not measured to
anything like the same precision.

A ±13-point interval cannot resolve a five-point difference. What it _can_ do is
distinguish "roughly the same as synthetic" from "much worse than synthetic", and that
is the question it was built to answer.

## The holdout is never tuned against

Enforced by a test, not by a convention.

`packages/harness/src/holdout/never-tune.test.ts` builds the import graph of the harness
and fails if anything on a tuning path — `versions/` or `generator/`, the code that
decides what gets sent to a model and what the corpus contains — can reach `holdout/`,
directly or transitively. It also strips comments from the prompt and the corpus
specification and asserts no code reference or document id survives. A prose comment
explaining why the holdout exists is fine and wanted; an import is not.

The selection itself is deterministic and stratified by language and difficulty, from a
seed derived from the corpus seed. A 25-document uniform draw could easily come back
nineteen English, or with no heavily degraded documents at all. And the loader rejects a
photograph of a document outside the selection rather than forgiving it, because
choosing which documents to photograph after seeing results is exactly what a holdout
rules out.

## The judge does not run here

The judge is **synthetic-only**, and the holdout gets no judge column.

Narration is where privacy-sensitive content lives on a real document, so a project that
sent narration to a second model for scoring would be building the habit it should not
have. The synthetic narration is ours and carries nothing; keeping the judge there and
saying so is cheaper than explaining later why it was fine.

## Producing it

```bash
pnpm holdout:print-sheet
```

Writes `packages/harness/holdout/print-sheet.pdf` — one document per A4 page, each with
its id printed small in the corner so a photograph can be named without guesswork — and
`packages/harness/holdout/manifest.json` recording the selection and the corpus hash it
was drawn from. A regenerated corpus invalidates the holdout loudly, because the
photographs depict specific pixels.

Then:

1. **Print it on ordinary office paper.** Not photo paper, not card. Do not scan it —
   scanning is a flatbed, which reintroduces exactly the planar, evenly-lit conditions
   the synthetic pipeline already simulates.
2. **Photograph each sheet with a phone camera**, across three lighting conditions and
   three angles:
   - lighting: `daylight`, `tungsten`, `sidelamp` (one side light, visible shadow)
   - angle: `flat` (overhead), `tilt15` (~15° off-axis), `tilt30` (~30° off-axis, and
     let the page curl rather than flattening it)
     Aim for 40–60 photographs across the 25 documents. More than one photograph of a
     document is expected and fine; the scorer clusters by document.
3. **Name each file** `<documentId>__<lighting>__<angle>.jpg` and put it in
   `packages/harness/holdout/photos/`.
4. **Verify:**

   ```bash
   pnpm holdout:verify
   ```

   It checks every filename, that each referenced document is in the selection, that no
   selected document is missing, and reports the interval to expect at the realised n.

The printing and photography steps are tracked in the README under "What is not run yet": they are
the one part of this project that a person has to do by hand.
