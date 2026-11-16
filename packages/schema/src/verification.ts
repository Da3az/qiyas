import { VAT_DENOMINATOR, VAT_NUMERATOR, vatApplies, type Currency } from './currency.ts';
import { checkIban } from './iban.ts';
import { vatOn, type Minor } from './money.ts';
import { BOX_COORD_MAX, type BoundingBox, type FeeLabel } from './receipt.ts';

/**
 * Model-free verification.
 *
 * Every check here can be evaluated without asking a model anything. That is
 * what makes them usable as the Phase 7 escalation trigger: routing on model
 * self-reported confidence routes on the same machinery that produced the
 * error, whereas routing on a failed checksum routes on arithmetic. The
 * document type was chosen so that these checks exist — the IBAN for a
 * checksum, the fees for cross-footing — which makes the choice of document
 * load-bearing for the architecture rather than cosmetic.
 */

export const CHECK_IDS = [
  'iban_mod97',
  'vat_rate',
  'debit_identity',
  'boxes_in_page',
  'fee_sum',
  'required_present',
] as const;
export type CheckId = (typeof CHECK_IDS)[number];

export interface VerificationCheck {
  id: CheckId;
  /**
   * The extracted values this check reads. Two checks whose variable sets
   * intersect are **dependent**: one wrong value fails both, so counting them
   * as two passes double-counts the same evidence.
   */
  variables: readonly string[];
  /**
   * Whether this check is a member of the declared independent set.
   *
   * `fee + VAT = total fees`, `amount + fees = total debited` and
   * `VAT = rate x fee` are all individually true identities, but they share
   * variables, so "three of four checks passed" is not three pieces of
   * evidence. The independent set below is pairwise variable-disjoint, and a
   * test asserts that mechanically rather than trusting this comment.
   */
  independent: boolean;
  description: string;
}

export const VERIFICATION_CHECKS: Readonly<Record<CheckId, VerificationCheck>> = {
  iban_mod97: {
    id: 'iban_mod97',
    variables: ['beneficiaryIban'],
    independent: true,
    description: 'The beneficiary IBAN has a valid country, length and ISO 7064 mod-97 checksum.',
  },
  vat_rate: {
    id: 'vat_rate',
    variables: ['fees.transfer_fee', 'fees.swift_fee', 'fees.correspondent_fee', 'fees.vat'],
    independent: true,
    description:
      'The VAT line equals 15% of the sum of the non-VAT fee lines, under the declared rounding mode.',
  },
  debit_identity: {
    id: 'debit_identity',
    variables: ['amount', 'totalFees', 'totalDebited'],
    independent: true,
    description: 'The transfer amount plus the total fees equals the total debited.',
  },
  boxes_in_page: {
    id: 'boxes_in_page',
    variables: ['boxes'],
    independent: true,
    description:
      'Every returned bounding box lies inside the page and has positive width and height.',
  },
  fee_sum: {
    id: 'fee_sum',
    variables: [
      'fees.transfer_fee',
      'fees.swift_fee',
      'fees.correspondent_fee',
      'fees.vat',
      'totalFees',
    ],
    independent: false,
    description:
      'The fee lines sum to the stated total fees. Shares variables with both vat_rate and debit_identity, so it is reported but never counted as independent evidence.',
  },
  required_present: {
    id: 'required_present',
    variables: [
      'reference',
      'valueDate',
      'currency',
      'senderName',
      'beneficiaryName',
      'beneficiaryIban',
      'amount',
      'totalDebited',
    ],
    independent: false,
    description:
      'No field the document always prints came back null. Overlaps every value check, so it escalates but does not add evidence.',
  },
};

/** The pairwise variable-disjoint subset. Machine-checked by a test. */
export const INDEPENDENT_CHECK_IDS: readonly CheckId[] = CHECK_IDS.filter(
  (id) => VERIFICATION_CHECKS[id].independent,
);

/**
 * Returns pairs of check ids whose variable sets intersect. The independence
 * claim above is true exactly when this returns nothing for the independent
 * subset.
 */
export function overlappingCheckPairs(ids: readonly CheckId[]): Array<[CheckId, CheckId]> {
  const pairs: Array<[CheckId, CheckId]> = [];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const a = ids[i];
      const b = ids[j];
      if (a === undefined || b === undefined) continue;
      const varsA = new Set(VERIFICATION_CHECKS[a].variables);
      const shares = VERIFICATION_CHECKS[b].variables.some((v) => varsA.has(v));
      if (shares) pairs.push([a, b]);
    }
  }
  return pairs;
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

export type CheckOutcome = 'pass' | 'fail' | 'not-applicable';

export interface CheckResult {
  id: CheckId;
  outcome: CheckOutcome;
  /** Human-readable detail, for the run detail page and for debugging. */
  detail: string;
}

/**
 * The normalised, parsed view a check needs.
 *
 * Nulls are meaningful: a check over a null variable is `not-applicable`, not
 * `fail`. Treating a missing value as a failed checksum would make the
 * escalation rate a function of the omission rate, and the escalation rate is
 * the number that decides whether routing saves money.
 */
export interface VerifiableExtraction {
  currency: Currency | null;
  amountMinor: Minor | null;
  totalFeesMinor: Minor | null;
  totalDebitedMinor: Minor | null;
  feesMinor: Partial<Record<FeeLabel, Minor>>;
  beneficiaryIban: string | null;
  boxes: Readonly<Record<string, BoundingBox | null>>;
  requiredPresent: Readonly<Record<string, boolean>>;
}

/** Sum of all fee lines present, skipping absent labels rather than coercing them. */
function sumFeeLines(fees: Partial<Record<FeeLabel, Minor>>): Minor {
  let total = 0;
  for (const value of Object.values(fees)) {
    if (typeof value === 'number') total += value;
  }
  return total;
}

function sumNonVatFees(fees: Partial<Record<FeeLabel, Minor>>): Minor | null {
  let total = 0;
  let any = false;
  for (const [label, value] of Object.entries(fees) as Array<[FeeLabel, Minor | undefined]>) {
    if (label === 'vat' || value === undefined) continue;
    total += value;
    any = true;
  }
  return any ? total : null;
}

export function runChecks(e: VerifiableExtraction): CheckResult[] {
  const results: CheckResult[] = [];

  // iban_mod97
  if (e.beneficiaryIban === null || e.beneficiaryIban === '') {
    results.push({ id: 'iban_mod97', outcome: 'not-applicable', detail: 'no IBAN returned' });
  } else {
    const c = checkIban(e.beneficiaryIban);
    results.push({
      id: 'iban_mod97',
      outcome: c.valid ? 'pass' : 'fail',
      detail: c.valid ? 'mod-97 remainder 1' : (c.reason ?? 'invalid'),
    });
  }

  // vat_rate
  const nonVat = sumNonVatFees(e.feesMinor);
  const vat = e.feesMinor.vat;
  if (e.currency === null) {
    results.push({ id: 'vat_rate', outcome: 'not-applicable', detail: 'currency unknown' });
  } else if (!vatApplies(e.currency)) {
    results.push({
      id: 'vat_rate',
      outcome: vat === undefined ? 'pass' : 'fail',
      detail:
        vat === undefined
          ? `no VAT line, correct for ${e.currency}`
          : `VAT line present but ${e.currency} transfers are not VAT-bearing in this corpus`,
    });
  } else if (vat === undefined || nonVat === null) {
    results.push({
      id: 'vat_rate',
      outcome: 'not-applicable',
      detail: 'VAT line or fee base missing',
    });
  } else {
    const expected = vatOn(nonVat);
    results.push({
      id: 'vat_rate',
      outcome: vat === expected ? 'pass' : 'fail',
      detail: `expected ${VAT_NUMERATOR}/${VAT_DENOMINATOR} of ${nonVat} = ${expected}, got ${vat}`,
    });
  }

  // debit_identity
  if (e.amountMinor === null || e.totalDebitedMinor === null) {
    results.push({
      id: 'debit_identity',
      outcome: 'not-applicable',
      detail: 'amount or total debited missing',
    });
  } else {
    // A document that prints no total-fees line still has fees; fall back to
    // the sum of the lines so the identity remains checkable.
    const feeTotal = e.totalFeesMinor ?? sumFeeLines(e.feesMinor);
    const expected = e.amountMinor + feeTotal;
    results.push({
      id: 'debit_identity',
      outcome: expected === e.totalDebitedMinor ? 'pass' : 'fail',
      detail: `${e.amountMinor} + ${feeTotal} = ${expected}, document says ${e.totalDebitedMinor}`,
    });
  }

  // boxes_in_page
  const badBoxes: string[] = [];
  let boxesSeen = 0;
  for (const [field, box] of Object.entries(e.boxes)) {
    if (box === null) continue;
    boxesSeen += 1;
    const [ymin, xmin, ymax, xmax] = box;
    const inRange = [ymin, xmin, ymax, xmax].every(
      (v) => Number.isFinite(v) && v >= 0 && v <= BOX_COORD_MAX,
    );
    if (!inRange || ymax <= ymin || xmax <= xmin) badBoxes.push(field);
  }
  results.push({
    id: 'boxes_in_page',
    outcome: boxesSeen === 0 ? 'not-applicable' : badBoxes.length === 0 ? 'pass' : 'fail',
    detail:
      boxesSeen === 0
        ? 'no boxes returned'
        : badBoxes.length === 0
          ? `${boxesSeen} boxes inside the page`
          : `out of page or degenerate: ${badBoxes.join(', ')}`,
  });

  // fee_sum (reported, not independent)
  if (e.totalFeesMinor === null) {
    results.push({ id: 'fee_sum', outcome: 'not-applicable', detail: 'no total fees line' });
  } else {
    const lineSum = sumFeeLines(e.feesMinor);
    results.push({
      id: 'fee_sum',
      outcome: lineSum === e.totalFeesMinor ? 'pass' : 'fail',
      detail: `lines sum to ${lineSum}, total fees says ${e.totalFeesMinor}`,
    });
  }

  // required_present (reported, not independent)
  const missing = Object.entries(e.requiredPresent)
    .filter(([, present]) => !present)
    .map(([field]) => field);
  results.push({
    id: 'required_present',
    outcome: missing.length === 0 ? 'pass' : 'fail',
    detail:
      missing.length === 0 ? 'all always-printed fields present' : `null: ${missing.join(', ')}`,
  });

  return results;
}

export interface VerificationVerdict {
  results: readonly CheckResult[];
  /** Independent checks that returned `pass`. The evidence count. */
  independentPassed: number;
  /** Independent checks that were applicable at all. The denominator. */
  independentApplicable: number;
  /** Any failing check, independent or not, escalates. */
  escalate: boolean;
  escalationReasons: readonly string[];
}

/**
 * The escalation decision.
 *
 * A **conjunction** over the independent set: routing keeps the cheap model's
 * answer only when every applicable independent check passes. Escalation also
 * fires on the dependent checks, because a failed cross-foot is still a reason
 * to ask a better model — it just is not additional *evidence* when reporting
 * how well verification works.
 */
export function verdict(results: readonly CheckResult[]): VerificationVerdict {
  const independent = new Set<CheckId>(INDEPENDENT_CHECK_IDS);
  let independentPassed = 0;
  let independentApplicable = 0;
  const reasons: string[] = [];

  for (const r of results) {
    if (independent.has(r.id) && r.outcome !== 'not-applicable') {
      independentApplicable += 1;
      if (r.outcome === 'pass') independentPassed += 1;
    }
    if (r.outcome === 'fail') reasons.push(`${r.id}: ${r.detail}`);
  }

  return {
    results,
    independentPassed,
    independentApplicable,
    escalate: reasons.length > 0,
    escalationReasons: reasons,
  };
}
