# The corpus

200 synthetic bank transfer receipts, roughly half Arabic and half English, each with
exact ground truth and a bounding box per field.

|                 |                                                          |
| --------------- | -------------------------------------------------------- |
| Documents       | 200                                                      |
| Languages       | Arabic and English, split evenly                         |
| Templates       | 8 — four per language, structurally distinct             |
| Currencies      | SAR, AED, USD, EUR, GBP, KWD, JPY                        |
| Difficulty tags | clean, light, moderate, heavy                            |
| Narration modes | purpose code (60%), free text (40%)                      |
| Swept axes      | JPEG quality and rotation, on a fixed 40-document subset |
| Committed size  | ~23 MiB of rendered PNGs plus records and manifest       |

Everything in it is synthetic. Names are assembled from common given-name and
family-name components; the institutions are invented. No production, client or real
personally-identifiable data is in this repository.

## Ground truth comes from generating documents, not from labelling them

The generator's input **is** the label. A record is sampled first — amount, currency,
dates, names, IBAN, fees — and the document is rendered from it, so ground truth is
exact and free, including the bounding boxes, because the renderer knows where it put
everything.

The alternative, starting from unlabelled documents, would leave the accuracy,
hallucination and omission columns unfillable. The results table would collapse to
latency and cost: the easy half, and exactly the shape this project exists to avoid.

## Reproducibility: what a seed fixes, and what it does not

**A seed fixes the JSON. It does not fix the pixels.** The rendered page depends on the
Chromium build, the font binaries, HarfBuzz and fontconfig. A CI job that regenerated
the corpus on every run would show accuracy deltas on a no-op change, and the regression
gate would flap for reasons that have nothing to do with the model.

So the split is:

- The **clean rendered PNG** is committed. It is the browser-dependent artifact.
- Everything downstream — the degraded images the model actually sees, and both swept
  axes — is **derived** deterministically by the image library and verified against the
  hashes in `manifest.json`. A `sharp` or `libvips` upgrade that changes encoder output
  fails `pnpm corpus:verify` instead of quietly moving a published number.
- Regeneration happens inside a **digest-pinned container**
  (`infra/corpus-regen.Dockerfile`), driven by `infra/regenerate-corpus.sh`.

The manifest stamps the **font binaries**, not the font packages:

```json
{
  "family": "Noto Naskh Arabic",
  "file": "/usr/share/fonts/noto/NotoNaskhArabic-Regular.ttf",
  "sha256": "6f0a92031367b2f5",
  "substituted": false
}
```

A pinned `fonts-noto-core=1.2.3` is only as good as the last time someone verified the
package still contains that face under that name on that distribution. Hashing the
resolved file identifies the glyph outlines directly, and is portable across package
managers. `pnpm corpus:verify` reports any difference between the current environment
and the one that produced the committed renders.

## Arabic fonts are a hard prerequisite that fails silently

With no Arabic face installed, the browser draws missing-glyph boxes. **No error, no
warning.** The run would produce 200 valid PNG files, a clean eval pass, and a near-zero
Arabic accuracy column that would be blamed on the model for days.

A non-empty-file check catches none of that, so the generator does two things instead:

1. Before rendering, `fc-match` is asked to resolve each intended family. A substitution
   fails immediately, naming the missing face, before the first page is drawn.
2. During rendering, the browser is asked through the **devtools protocol**
   (`CSS.getPlatformFontsForNode`) which font actually drew each element. If the dominant
   family is not the intended one, the build fails.

Each template names exactly one face with **no fallback list**, which is what makes the
second check meaningful: a fallback list would hide whether a substitution or a
missing-glyph box happened.

The probe queries `.l` — a class on every printed field label in all four layouts. An
earlier version probed `h1`, which the boxed layout does not have, so the assertion
reported "no font" and would have passed had it been written to tolerate that. A
selector that matches nothing is treated as a failure for exactly that reason.

## What varies

**Locale.** Arabic-Indic digits U+0660–0669 on 60% of Arabic documents; Arabic decimal
U+066B and thousands U+066C separators; Hijri dates in both written and numeric form,
converted through the Umm al-Qura calendar with the numbering system pinned explicitly;
Arabic month names; bidirectional context, with the IBAN and reference printed
left-to-right inside right-to-left paragraphs.

**Extended Arabic-Indic digits U+06F0–06F9 are never generated.** That range is Persian
and Urdu, not Arabic. Including it would inflate the measured gain from the locale fix
with an artifact of our own corpus rather than a property of the model. A test asserts
they never appear.

**Dates.** ISO, `dd/mm/yyyy`, `dd.mm.yyyy`, `mm/dd/yyyy`, written month names in both
languages, and Hijri. **All three all-numeric styles are ambiguous**, not just
`mm/dd/yyyy`: `03/04/2026` is two different dates whichever convention printed it, and
`AMBIGUOUS_DATE_STYLES` lists all three. They are sliced separately by `dateStyle` so
the ambiguous subset can be read on its own.

The prompt asks for the date exactly as printed, so the model is not resolving the
order at all — the scorer is, with one fixed `dmy` assumption. That assumption is wrong
by construction on 3 documents, and those 3 are scored wrong no matter what any model
returns. This is our generator's ambiguity interacting with our scorer's convention,
not the model's error, and it is quantified in
[evals.md § Ambiguous dates](evals.md#ambiguous-dates--a-known-bounded-signed-defect-in-this-scorer).

**Absence.** The sender account, beneficiary account, narration and total-fees line are
each omitted on a declared fraction of documents. Without that, every non-null answer
would be either right or a misread, and the hallucination column would be structurally
empty — which would look like a solved problem rather than an unmeasured one.

**Money.** Integer minor units end-to-end. KWD has three decimal places and JPY has
zero, so the conversion is not a hidden `* 100`. VAT at 15% applies only to SAR
documents, computed on the sum of the non-VAT fee lines under a declared half-away-from-
zero rounding mode, and asserted across the whole corpus at generation time.

## Difficulty, frozen before the baseline ran

| Tag      | Share | Grayscale | Blur σ | JPEG q       | Contrast  | Noise |
| -------- | ----- | --------- | ------ | ------------ | --------- | ----- |
| clean    | 25%   | —         | —      | lossless PNG | —         | —     |
| light    | 30%   | —         | —      | 85           | ×1.03 −3  | —     |
| moderate | 30%   | yes       | 0.5    | 65           | ×1.08 −8  | 0.05  |
| heavy    | 15%   | yes       | 1.1    | 40           | ×1.15 −16 | 0.12  |

These weights were fixed before any baseline ran, and they are hashed into the corpus
manifest — changing one changes the corpus hash, which changes every evidence file's
provenance header. Tuning difficulty until the baseline fails is test-set tuning, and it
would make every downstream figure a number we selected rather than measured. **If the
baseline scores well on this, that number gets published.**

Better than a single operating point, the harness publishes an **accuracy-versus-
degradation curve** by sweeping one axis at a time. That is immune to the tuning charge
in a way a point estimate is not.

## Rotation is its own axis, deliberately not bundled

Image skew is a documented trigger for digit corruption in vision models: wrong or extra
digits in reference and amount fields, vanishing when the image is aligned. That is the
exact failure mode in the exact fields this project measures. Folding it into a
difficulty level would hide the finding inside a composite, so it is swept separately at
0°, 1°, 2°, 5° and 10° — the skew a photographed or hastily fed page actually has, not
45°.

It also makes **deskew-before-sending** a legitimate extra intervention row with zero
model cost.

**Localisation is not scored on the rotation axis.** Rotation expands the canvas and
moves every box, so a box comparison there would measure our own coordinate arithmetic
rather than the model. The rotation sweep reports value accuracy only.

## What the degradation pipeline cannot simulate

This list is a credibility asset, not an apology. The capabilities were checked against
the image library's installed type definitions, not assumed.

**Primitives** — genuine operations: grayscale, gaussian blur, linear contrast and
brightness, rotation, JPEG quality.

**Approximated** — sensor noise. There is no noise operation. What happens is a
_composited monochrome noise layer under an overlay blend_, which is a blend-mode
approximation, not true additive per-pixel noise.

**Not achievable at all:**

- perspective and keystone distortion — `affine` takes a 2×2 matrix, so it can rotate,
  scale and shear; all linear. Perspective needs a 3×3 projective transform.
- page curl and non-planar paper
- spatially varying lens blur
- directional shadows and specular highlights from a point light source
- print halftoning and toner speckle
- ink bleed and paper show-through

The first two are the characteristic artifacts of **photographing** a document. That is
precisely why the holdout set in `docs/holdout.md` is photographs rather than more
synthetic degradation: it is the only way to get that artifact class without pretending
to simulate it.

## Known simplifications

Stated rather than hidden, because each one is a place a skeptic could reasonably push:

- **One currency per document.** A real outward remittance can show the transfer amount
  in the beneficiary's currency and the debit in the sender's, with an FX rate. Here
  every figure on a document is in one currency. This keeps the arithmetic checks
  independent and the minor-unit handling unambiguous, at the cost of some realism.
- **VAT follows the document currency, not the issuing bank.** A Saudi bank charges
  VAT on its own fees regardless of the transfer currency. Here VAT appears only on SAR
  documents. The benefit is that the VAT check has a genuine applicable and
  not-applicable subset rather than being universal.
- **Eight layouts, one author.** Template variety bounds template overfitting only as
  far as eight layouts go. Real institutional diversity is one of the two things the
  holdout set explicitly does _not_ cover either; `docs/holdout.md` says so.
- **Narration is drawn from a combinatorial pool**, not written freely. It is assembled
  from a subject, an object and a qualifier so repeats are not identical, but the
  vocabulary is bounded.

## Commands

```bash
pnpm corpus:verify                 # hashes every record and render, re-derives every image
pnpm corpus:generate               # regenerate on this machine (not canonical)
./infra/regenerate-corpus.sh       # regenerate in the digest-pinned container (canonical)
```
