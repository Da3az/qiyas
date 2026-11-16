import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  checkIban,
  isValidIsoDate,
  parseDateLocale,
  parseMinor,
  vatApplies,
  vatOn,
  type FeeLabel,
} from '@qiyas/schema';
import {
  CORPUS_SEED,
  CORPUS_SIZE,
  CURRENCY_WEIGHTS,
  DIFFICULTY_WEIGHTS,
  LANGUAGE_WEIGHTS,
  NARRATION_MODE_WEIGHTS,
  VALUE_DATE_WINDOW,
} from './corpus-spec.ts';
import { generateDocument, type GeneratedDocument } from './record.ts';
import { applyChain, LOCALE_IDENTIFIER_CHAIN, LOCALE_NUMERIC_CHAIN } from '@qiyas/schema';

/**
 * Corpus-wide invariants.
 *
 * These run over every record in the corpus, not a sample. An invalid
 * ground-truth IBAN on one document in two hundred would make the checksum
 * validator reject the model's *correct* extraction on that document — and
 * inflate the escalation rate, which is the number that decides whether
 * routing saves money. A sampled check would find it four times out of five.
 */
const CORPUS: GeneratedDocument[] = Array.from({ length: CORPUS_SIZE }, (_, i) =>
  generateDocument(CORPUS_SEED, i),
);

describe('determinism', () => {
  it('produces identical records from the same seed', () => {
    for (const index of [0, 37, 101, 199]) {
      const a = generateDocument(CORPUS_SEED, index);
      const b = generateDocument(CORPUS_SEED, index);
      expect(canonicalJson(a)).toBe(canonicalJson(b));
    }
  });

  it('produces different records from different corpus seeds', () => {
    expect(canonicalJson(generateDocument(1, 0).truth)).not.toBe(
      canonicalJson(generateDocument(2, 0).truth),
    );
  });

  it('gives every document a unique id', () => {
    expect(new Set(CORPUS.map((d) => d.spec.id)).size).toBe(CORPUS_SIZE);
  });
});

describe('IBAN mod-97 holds across the entire corpus', () => {
  it('has no invalid ground-truth IBAN', () => {
    const invalid = CORPUS.filter((d) => !checkIban(d.truth.beneficiaryIban).valid).map((d) => ({
      id: d.spec.id,
      iban: d.truth.beneficiaryIban,
      reason: checkIban(d.truth.beneficiaryIban).reason,
    }));
    expect(invalid).toEqual([]);
  });

  it('round-trips the printed, grouped form back to the compact truth', () => {
    for (const d of CORPUS) {
      expect(applyChain(d.printed.beneficiaryIban, LOCALE_IDENTIFIER_CHAIN)).toBe(
        d.truth.beneficiaryIban,
      );
    }
  });

  it('covers more than one IBAN country, so length handling is exercised', () => {
    const countries = new Set(CORPUS.map((d) => d.truth.beneficiaryIban.slice(0, 2)));
    expect(countries.size).toBeGreaterThan(3);
  });
});

describe('the fee arithmetic holds across the entire corpus', () => {
  it('computes VAT as the declared rate on the non-VAT base, under the declared rounding', () => {
    const failures: string[] = [];
    for (const d of CORPUS) {
      const vat = d.truth.fees.find((f) => f.label === 'vat');
      const base = d.truth.fees
        .filter((f) => f.label !== 'vat')
        .reduce((s, f) => s + f.amountMinor, 0);
      if (vatApplies(d.truth.currency)) {
        if (vat === undefined || vat.amountMinor !== vatOn(base)) {
          failures.push(`${d.spec.id}: expected ${vatOn(base)}, got ${vat?.amountMinor}`);
        }
      } else if (vat !== undefined) {
        failures.push(`${d.spec.id}: VAT line on a ${d.truth.currency} document`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('has at least one document on each side of the VAT applicability split', () => {
    // Otherwise the vat_rate check would be either always applicable or never,
    // and the not-applicable branch would never be exercised by a real run.
    const withVat = CORPUS.filter((d) => d.truth.fees.some((f) => f.label === 'vat'));
    expect(withVat.length).toBeGreaterThan(20);
    expect(CORPUS.length - withVat.length).toBeGreaterThan(20);
  });

  it('satisfies amount plus fees equals total debited', () => {
    for (const d of CORPUS) {
      const lineSum = d.truth.fees.reduce((s, f) => s + f.amountMinor, 0);
      expect(d.truth.amountMinor + lineSum).toBe(d.truth.totalDebitedMinor);
    }
  });

  it('always prints at least a transfer fee', () => {
    for (const d of CORPUS) {
      expect(d.truth.fees.some((f) => f.label === 'transfer_fee')).toBe(true);
    }
  });

  it('draws fees from a small discrete set, which is why the control row exists', () => {
    // A predictor that ignores the document and emits the modal fee scores
    // well on these fields. The majority-class baseline quantifies exactly how
    // many points that is worth.
    const byLabel = new Map<FeeLabel, Set<number>>();
    for (const d of CORPUS) {
      for (const f of d.truth.fees) {
        const set = byLabel.get(f.label) ?? new Set<number>();
        set.add(f.amountMinor);
        byLabel.set(f.label, set);
      }
    }
    const transferValues = byLabel.get('transfer_fee');
    expect(transferValues).toBeDefined();
    expect(transferValues?.size ?? 0).toBeLessThanOrEqual(24);
  });
});

describe('printed strings round-trip to the canonical truth', () => {
  it('parses every printed amount back to its minor units', () => {
    for (const d of CORPUS) {
      const normalised = applyChain(d.printed.amount, LOCALE_NUMERIC_CHAIN);
      expect(parseMinor(normalised, d.truth.currency)).toBe(d.truth.amountMinor);
    }
  });

  it('parses every printed total debited back to its minor units', () => {
    for (const d of CORPUS) {
      const normalised = applyChain(d.printed.totalDebited, LOCALE_NUMERIC_CHAIN);
      expect(parseMinor(normalised, d.truth.currency)).toBe(d.truth.totalDebitedMinor);
    }
  });

  it('parses every printed fee line back to its minor units', () => {
    for (const d of CORPUS) {
      for (const printedFee of d.printed.fees) {
        const truth = d.truth.fees.find((f) => f.label === printedFee.label);
        expect(truth).toBeDefined();
        const normalised = applyChain(printedFee.amount, LOCALE_NUMERIC_CHAIN);
        expect(parseMinor(normalised, d.truth.currency)).toBe(truth?.amountMinor);
      }
    }
  });

  it('parses every printed date back to its ISO ground truth', () => {
    // Including the Hijri and Arabic-month-name styles, and including the
    // Arabic-Indic digit variants, which have to go through the numeric chain
    // before the date parser ever sees them.
    for (const d of CORPUS) {
      const digits = applyChain(d.printed.valueDate, ['arabicIndicDigitsToWestern', 'trim']);
      const parsed = parseDateLocale(digits, {
        numericOrder: d.spec.dateStyle === 'mdy-slash' ? 'mdy' : 'dmy',
      });
      expect(parsed, `${d.spec.id} (${d.spec.dateStyle}): ${d.printed.valueDate}`).toBe(
        d.truth.valueDateIso,
      );
    }
  });

  it('keeps every value date inside the declared window', () => {
    for (const d of CORPUS) {
      expect(isValidIsoDate(d.truth.valueDateIso)).toBe(true);
      expect(d.truth.valueDateIso >= VALUE_DATE_WINDOW.fromIso).toBe(true);
      expect(d.truth.valueDateIso <= VALUE_DATE_WINDOW.toIso).toBe(true);
    }
  });
});

describe('the realised distributions match the declared ones', () => {
  const fractionOf = <T extends string>(pick: (d: GeneratedDocument) => T) => {
    const tally = new Map<T, number>();
    for (const d of CORPUS) tally.set(pick(d), (tally.get(pick(d)) ?? 0) + 1);
    return (key: T) => (tally.get(key) ?? 0) / CORPUS_SIZE;
  };

  /**
   * Assert a realised fraction against its declared weight, with a tolerance
   * derived from the sampling distribution rather than chosen by feel.
   *
   * At n = 200 the standard error on p = 0.3 is about 0.032, so a realised
   * 0.355 is 1.7 standard errors out — entirely ordinary, and a hand-picked
   * +/- 0.05 tolerance would have called it a failure. This check exists to
   * catch a *wiring* error — a weight ignored, two tags swapped, a key
   * misspelled — not to re-test the sampler, which `prng.test.ts` already
   * covers. Four standard errors is wide enough never to flake and narrow
   * enough to catch a weight that is simply not being read.
   */
  const SAMPLING_ERRORS_ALLOWED = 4;
  const expectNearWeight = (realised: number, declared: number) => {
    const standardError = Math.sqrt((declared * (1 - declared)) / CORPUS_SIZE);
    expect(Math.abs(realised - declared)).toBeLessThanOrEqual(
      SAMPLING_ERRORS_ALLOWED * standardError,
    );
  };

  it('splits language roughly evenly', () => {
    const f = fractionOf((d) => d.spec.language);
    expectNearWeight(f('ar'), LANGUAGE_WEIGHTS.ar);
    expectNearWeight(f('en'), LANGUAGE_WEIGHTS.en);
  });

  it('realises the frozen difficulty mix', () => {
    const f = fractionOf((d) => d.spec.difficulty);
    for (const [tag, weight] of Object.entries(DIFFICULTY_WEIGHTS)) {
      expectNearWeight(f(tag as never), weight);
    }
  });

  it('realises the declared narration mix, which sets the judge denominator', () => {
    const f = fractionOf((d) => d.spec.narrationMode);
    expectNearWeight(f('free_text'), NARRATION_MODE_WEIGHTS.free_text);
  });

  it('keeps SAR a plurality rather than a monopoly', () => {
    const f = fractionOf((d) => d.spec.currency);
    expectNearWeight(f('SAR'), CURRENCY_WEIGHTS.SAR);
    expect(f('SAR')).toBeLessThan(0.6);
  });

  it('uses all eight templates', () => {
    expect(new Set(CORPUS.map((d) => d.spec.templateId)).size).toBe(8);
  });

  it('emits Arabic-Indic digits on a real share of Arabic documents', () => {
    const arabic = CORPUS.filter((d) => d.spec.language === 'ar');
    const indic = arabic.filter((d) => d.spec.digitScript === 'arabic-indic');
    expect(indic.length / arabic.length).toBeGreaterThan(0.4);
  });

  it('never emits extended Arabic-Indic digits, which are Persian and Urdu', () => {
    const extended = /[۰-۹]/u;
    for (const d of CORPUS) {
      const printed = canonicalJson(d.printed);
      expect(extended.test(printed), `${d.spec.id} contains U+06F0-06F9`).toBe(false);
    }
  });

  it('includes Hijri dates, which are common on Arabic financial documents', () => {
    const hijri = CORPUS.filter((d) => d.spec.dateStyle.startsWith('hijri'));
    expect(hijri.length).toBeGreaterThan(10);
  });

  it('leaves a real omission and fabrication surface', () => {
    // Without absent optional fields, every non-null answer would be either
    // right or a misread and the hallucination column would be structurally
    // empty — which would look like a solved problem rather than an unmeasured
    // one.
    const missingNarration = CORPUS.filter((d) => d.truth.narration === null);
    const missingSenderAccount = CORPUS.filter((d) => d.truth.senderAccount === null);
    const missingTotalFees = CORPUS.filter((d) => d.truth.totalFeesMinor === null);
    expect(missingNarration.length).toBeGreaterThan(10);
    expect(missingSenderAccount.length).toBeGreaterThan(10);
    expect(missingTotalFees.length).toBeGreaterThan(10);
  });

  it('includes names long enough to wrap on the narrow templates', () => {
    const long = CORPUS.filter((d) => d.truth.beneficiaryName.split(' ').length > 3);
    expect(long.length).toBeGreaterThan(5);
  });
});
