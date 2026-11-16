import {
  composeIban,
  isoToUtc,
  renderDate,
  utcToIso,
  vatApplies,
  vatOn,
  type Currency,
  type DateStyle,
  type FeeLabel,
  type GroundTruthFeeLine,
  type GroundTruthReceipt,
  type NarrationMode,
} from '@qiyas/schema';
import {
  AMOUNT_RANGE_MINOR,
  ARABIC_DIGIT_SCRIPT_WEIGHTS,
  CURRENCY_WEIGHTS,
  DATE_STYLE_WEIGHTS,
  DIFFICULTY_WEIGHTS,
  FEE_LINE_PRESENCE,
  FEE_MENUS,
  LANGUAGE_WEIGHTS,
  NARRATION_MODE_WEIGHTS,
  OPTIONAL_FIELD_PRESENCE,
  TEMPLATE_IDS,
  VALUE_DATE_WINDOW,
  type DifficultyTag,
  type DigitScript,
  type Language,
  type TemplateId,
} from './corpus-spec.ts';
import { renderAccount, renderIban, renderMoney, toArabicIndicDigits } from './localise.ts';
import {
  ARABIC_FAMILY_NAMES,
  ARABIC_GIVEN_NAMES,
  CITIES,
  ENGLISH_FAMILY_NAMES,
  ENGLISH_GIVEN_NAMES,
  FREE_TEXT_OBJECTS,
  FREE_TEXT_QUALIFIERS,
  FREE_TEXT_SUBJECTS,
  INSTITUTIONS,
  LONG_NAME_SUFFIXES,
  LONG_NAME_SUFFIXES_EN,
  PURPOSE_CODES,
  type Institution,
} from './pools.ts';
import { deriveSeed, Prng } from './prng.ts';

/**
 * Ground truth comes from generating documents from labels, not from labelling
 * documents.
 *
 * The label *is* the generator's input, so ground truth is exact and free —
 * including the bounding boxes, because the renderer knows where it put
 * everything. Starting from unlabelled documents instead would leave the
 * accuracy, hallucination and omission columns unfillable, and the table would
 * reduce to latency and cost: the easy half, and exactly the shape this
 * project exists to avoid.
 */

export interface DocumentSpec {
  id: string;
  /** Derived from the corpus seed and the index, mixed rather than added. */
  seed: number;
  index: number;
  language: Language;
  templateId: TemplateId;
  difficulty: DifficultyTag;
  currency: Currency;
  digitScript: DigitScript;
  dateStyle: DateStyle;
  narrationMode: NarrationMode;
  institution: Institution;
  city: { ar: string; en: string };
  /** Whether this template groups thousands at all. */
  groupedThousands: boolean;
  present: {
    senderAccount: boolean;
    beneficiaryAccount: boolean;
    narration: boolean;
    totalFeesLine: boolean;
  };
}

/** Exactly the strings the template renders, in document order. */
export interface PrintedReceipt {
  reference: string;
  valueDate: string;
  currency: string;
  senderName: string;
  senderAccount: string | null;
  beneficiaryName: string;
  beneficiaryAccount: string | null;
  beneficiaryIban: string;
  narration: string | null;
  amount: string;
  fees: Array<{ label: FeeLabel; printedLabel: string; amount: string }>;
  totalFees: string | null;
  totalDebited: string;
}

export type GroundTruth = Omit<GroundTruthReceipt, 'boxes'>;

export interface GeneratedDocument {
  spec: DocumentSpec;
  truth: GroundTruth;
  printed: PrintedReceipt;
}

const REFERENCE_PREFIXES = ['TRX', 'FT', 'REM', 'OTT'] as const;
const REFERENCE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Sample an amount log-uniformly, then round it the way a real amount is
 * round.
 *
 * Uniform sampling over a wide range is almost entirely large values, and
 * digit count is plausibly the variable that matters for a misread, so a
 * uniform corpus would under-represent short amounts. The rounding mix keeps
 * both tidy and untidy amounts, because a model that has learned "amounts end
 * in 00" would otherwise get a free win.
 */
function sampleAmountMinor(rng: Prng, currency: Currency, exponent: number): number {
  const [lo, hi] = AMOUNT_RANGE_MINOR[currency];
  const logLo = Math.log(lo);
  const logHi = Math.log(hi);
  const raw = Math.round(Math.exp(logLo + rng.next() * (logHi - logLo)));

  const unit = 10 ** exponent;
  const style = rng.pickWeighted({ whole: 0.5, hundreds: 0.3, exact: 0.2 });
  if (style === 'whole') return Math.max(unit, Math.round(raw / unit) * unit);
  if (style === 'hundreds') {
    const step = unit * 100;
    return Math.max(step, Math.round(raw / step) * step);
  }
  return Math.max(1, raw);
}

function sampleValueDateIso(rng: Prng): string {
  const from = isoToUtc(VALUE_DATE_WINDOW.fromIso).getTime();
  const to = isoToUtc(VALUE_DATE_WINDOW.toIso).getTime();
  const days = Math.round((to - from) / 86_400_000);
  return utcToIso(new Date(from + rng.intBetween(0, days) * 86_400_000));
}

function sampleName(rng: Prng, language: Language): string {
  if (language === 'ar') {
    const given = rng.pick(ARABIC_GIVEN_NAMES);
    const family = rng.pick(ARABIC_FAMILY_NAMES);
    // A minority of names are long enough to wrap on the narrow templates,
    // which is the one case where exact string equality is the wrong
    // comparator and the only reason the name fields carry a tolerance.
    return rng.bool(0.12)
      ? `${given} ${rng.pick(LONG_NAME_SUFFIXES)} ${family}`
      : `${given} ${family}`;
  }
  const given = rng.pick(ENGLISH_GIVEN_NAMES);
  const family = rng.pick(ENGLISH_FAMILY_NAMES);
  return rng.bool(0.12)
    ? `${given} ${rng.pick(LONG_NAME_SUFFIXES_EN)} ${family}`
    : `${given} ${family}`;
}

function sampleNarration(rng: Prng, language: Language, mode: NarrationMode): string {
  if (mode === 'purpose_code') {
    const purpose = rng.pick(PURPOSE_CODES);
    const label = language === 'ar' ? purpose.ar : purpose.en;
    // Half print the bare code, so the field is not trivially a lookup of a
    // four-letter token that always sits beside its translation.
    return rng.bool(0.5) ? purpose.code : `${purpose.code} - ${label}`;
  }
  const subject = rng.pick(FREE_TEXT_SUBJECTS[language]);
  const object = rng.pick(FREE_TEXT_OBJECTS[language]);
  const reference = rng.digits(rng.intBetween(3, 5));
  const qualifier = rng.pick(FREE_TEXT_QUALIFIERS[language]);
  const core = `${subject} ${object} ${reference}`;
  return qualifier === ''
    ? core
    : `${core}، ${qualifier}`.replace('، ', language === 'ar' ? '، ' : ', ');
}

/**
 * Fee lines, with VAT computed from the declared rate and rounding mode.
 *
 * VAT appears only on SAR documents, which is what gives the VAT arithmetic
 * check both a real applicable subset and a real not-applicable subset. The
 * base is the sum of the non-VAT lines, so adding a SWIFT fee changes the VAT
 * — otherwise the VAT line would be a function of one field and the check
 * would be far weaker than it looks.
 */
function sampleFees(rng: Prng, currency: Currency): GroundTruthFeeLine[] {
  const menu = FEE_MENUS[currency];
  const lines: GroundTruthFeeLine[] = [
    { label: 'transfer_fee', amountMinor: rng.pick(menu.transfer_fee) },
  ];
  if (rng.bool(FEE_LINE_PRESENCE.swift_fee ?? 0)) {
    lines.push({ label: 'swift_fee', amountMinor: rng.pick(menu.swift_fee) });
  }
  if (rng.bool(FEE_LINE_PRESENCE.correspondent_fee ?? 0)) {
    lines.push({ label: 'correspondent_fee', amountMinor: rng.pick(menu.correspondent_fee) });
  }
  if (vatApplies(currency)) {
    const base = lines.reduce((sum, l) => sum + l.amountMinor, 0);
    lines.push({ label: 'vat', amountMinor: vatOn(base) });
  }
  return lines;
}

function sampleIban(rng: Prng, institution: Institution): string {
  const country = institution.ibanCountry;
  const bodyLength = (
    { SA: 20, AE: 19, KW: 26, BH: 18, QA: 25, EG: 25 } satisfies Record<typeof country, number>
  )[country];
  return composeIban(country, rng.digits(bodyLength));
}

const CURRENCY_EXPONENTS: Readonly<Record<Currency, number>> = {
  SAR: 2,
  AED: 2,
  USD: 2,
  EUR: 2,
  GBP: 2,
  KWD: 3,
  JPY: 0,
};

/** How this document prints its currency: the ISO code, or a written name. */
function renderCurrency(rng: Prng, currency: Currency, language: Language): string {
  const names: Partial<Record<Currency, { ar: string; en: string }>> = {
    SAR: { ar: 'ريال سعودي', en: 'Saudi Riyal' },
    AED: { ar: 'درهم إماراتي', en: 'UAE Dirham' },
    USD: { ar: 'دولار أمريكي', en: 'US Dollar' },
    EUR: { ar: 'يورو', en: 'Euro' },
    GBP: { ar: 'جنيه إسترليني', en: 'Pound Sterling' },
    KWD: { ar: 'دينار كويتي', en: 'Kuwaiti Dinar' },
    JPY: { ar: 'ين ياباني', en: 'Japanese Yen' },
  };
  const written = names[currency];
  if (written === undefined || rng.bool(0.6)) return currency;
  return language === 'ar' ? written.ar : written.en;
}

export function generateDocument(corpusSeed: number, index: number): GeneratedDocument {
  const seed = deriveSeed(corpusSeed, index);
  const rng = new Prng(seed);

  const language = rng.pickWeighted(LANGUAGE_WEIGHTS);
  const templateId = rng.pick<TemplateId>(TEMPLATE_IDS[language]);
  const difficulty = rng.pickWeighted(DIFFICULTY_WEIGHTS);
  const currency = rng.pickWeighted(CURRENCY_WEIGHTS);
  const digitScript: DigitScript =
    language === 'ar' ? rng.pickWeighted(ARABIC_DIGIT_SCRIPT_WEIGHTS) : 'western';
  const dateStyle = rng.pickWeighted(DATE_STYLE_WEIGHTS[language]) as DateStyle;
  const narrationMode = rng.pickWeighted(NARRATION_MODE_WEIGHTS);
  const institution = rng.pick(INSTITUTIONS);
  const city = rng.pick(CITIES);
  const groupedThousands = rng.bool(0.85);

  const present = {
    senderAccount: rng.bool(OPTIONAL_FIELD_PRESENCE.senderAccount),
    beneficiaryAccount: rng.bool(OPTIONAL_FIELD_PRESENCE.beneficiaryAccount),
    narration: rng.bool(OPTIONAL_FIELD_PRESENCE.narration),
    totalFeesLine: rng.bool(OPTIONAL_FIELD_PRESENCE.totalFeesLine),
  };

  const spec: DocumentSpec = {
    id: `doc-${String(index).padStart(4, '0')}`,
    seed,
    index,
    language,
    templateId,
    difficulty,
    currency,
    digitScript,
    dateStyle,
    narrationMode,
    institution,
    city,
    groupedThousands,
    present,
  };

  const exponent = CURRENCY_EXPONENTS[currency];
  const amountMinor = sampleAmountMinor(rng, currency, exponent);
  const fees = sampleFees(rng, currency);
  const totalFeesMinor = fees.reduce((sum, l) => sum + l.amountMinor, 0);
  const totalDebitedMinor = amountMinor + totalFeesMinor;

  const reference = `${rng.pick(REFERENCE_PREFIXES)}${rng.digits(4)}${rng.fromAlphabet(3, REFERENCE_ALPHABET)}`;
  const valueDateIso = sampleValueDateIso(rng);
  const senderName = sampleName(rng, language);
  const beneficiaryName = sampleName(rng, language);
  const senderAccount = rng.digits(rng.intBetween(10, 14));
  const beneficiaryAccount = rng.digits(rng.intBetween(10, 14));
  const beneficiaryIban = sampleIban(rng, institution);
  const narration = sampleNarration(rng, language, narrationMode);

  const truth: GroundTruth = {
    currency,
    amountMinor,
    valueDateIso,
    senderName,
    senderAccount: present.senderAccount ? senderAccount : null,
    beneficiaryName,
    beneficiaryAccount: present.beneficiaryAccount ? beneficiaryAccount : null,
    beneficiaryIban,
    reference,
    narration: present.narration ? narration : null,
    narrationMode,
    fees,
    totalFeesMinor: present.totalFeesLine ? totalFeesMinor : null,
    totalDebitedMinor,
  };

  const moneyOptions = { script: digitScript, grouped: groupedThousands };
  const feeLabelKey = language === 'ar' ? 'ar' : 'en';

  const printed: PrintedReceipt = {
    reference,
    valueDate: renderPrintedDate(valueDateIso, dateStyle, digitScript),
    currency: renderCurrency(rng, currency, language),
    senderName,
    senderAccount: present.senderAccount ? renderAccount(senderAccount, digitScript) : null,
    beneficiaryName,
    beneficiaryAccount: present.beneficiaryAccount
      ? renderAccount(beneficiaryAccount, digitScript)
      : null,
    beneficiaryIban: renderIban(beneficiaryIban),
    narration: present.narration ? narration : null,
    amount: renderMoney(amountMinor, currency, moneyOptions),
    fees: fees.map((line) => ({
      label: line.label,
      printedLabel: FEE_PRINTED_LABELS[feeLabelKey][line.label],
      amount: renderMoney(line.amountMinor, currency, moneyOptions),
    })),
    totalFees: present.totalFeesLine ? renderMoney(totalFeesMinor, currency, moneyOptions) : null,
    totalDebited: renderMoney(totalDebitedMinor, currency, moneyOptions),
  };

  return { spec, truth, printed };
}

/**
 * Dates are rendered through the schema package's `renderDate`, then the digits
 * are converted if the document uses the Arabic-Indic script. Converting after
 * rendering keeps the calendar conversion and the digit conversion as two
 * separate, separately testable steps.
 */
function renderPrintedDate(iso: string, style: DateStyle, script: DigitScript): string {
  const rendered = renderDate(iso, style);
  return script === 'arabic-indic' ? toArabicIndicDigits(rendered) : rendered;
}

const FEE_PRINTED_LABELS: Readonly<Record<'ar' | 'en', Readonly<Record<FeeLabel, string>>>> = {
  ar: {
    transfer_fee: 'رسوم التحويل',
    vat: 'ضريبة القيمة المضافة',
    swift_fee: 'رسوم سويفت',
    correspondent_fee: 'رسوم البنك المراسل',
  },
  en: {
    transfer_fee: 'Transfer Fee',
    vat: 'VAT',
    swift_fee: 'SWIFT Fee',
    correspondent_fee: 'Correspondent Bank Fee',
  },
};

export { FEE_PRINTED_LABELS, CURRENCY_EXPONENTS };
