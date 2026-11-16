import {
  applyChain,
  canonicalCurrency,
  canonicalFeeLabel,
  chainFor,
  FIELD_SPEC,
  isCurrency,
  tryParseMinor,
  type BoundingBox,
  type Currency,
  type ExtractionOutput,
  type FeeLabel,
  type Normaliser,
  type VerifiableExtraction,
} from '@qiyas/schema';

/**
 * Turn a model's answer into the shape the model-free checks need.
 *
 * The checks are the routing signal, so this conversion runs on the *model's*
 * output only — never with any help from ground truth. If it took the currency
 * from the record rather than from what the model returned, the escalation
 * rate would be measured under information the production path does not have,
 * and the cost column that depends on it would be wrong.
 */
export function toVerifiable(
  output: ExtractionOutput,
  normaliser: Normaliser,
): VerifiableExtraction {
  const normalise = (value: string, key: keyof typeof FIELD_SPEC) =>
    applyChain(value, chainFor(normaliser, FIELD_SPEC[key]));

  const currency = readCurrency(output.currency, normaliser);

  const money = (value: string | null, key: keyof typeof FIELD_SPEC): number | null => {
    if (value === null || currency === null) return null;
    return tryParseMinor(normalise(value, key), currency);
  };

  const feesMinor: Partial<Record<FeeLabel, number>> = {};
  if (currency !== null) {
    for (const line of output.fees) {
      const label = canonicalFeeLabel(line.label);
      if (label === null) continue;
      const amount = tryParseMinor(normalise(line.amount, 'fees'), currency);
      if (amount !== null) feesMinor[label] = amount;
    }
  }

  const boxes: Record<string, BoundingBox | null> = {};
  for (const [field, box] of Object.entries(output.boxes)) boxes[field] = box;

  return {
    currency,
    amountMinor: money(output.amount, 'amount'),
    totalFeesMinor: money(output.totalFees, 'totalFees'),
    totalDebitedMinor: money(output.totalDebited, 'totalDebited'),
    feesMinor,
    beneficiaryIban:
      output.beneficiaryIban === null ? null : normalise(output.beneficiaryIban, 'beneficiaryIban'),
    boxes,
    // Only the fields the generator prints on every document. A null here is a
    // genuine omission rather than a field the page never had.
    requiredPresent: {
      reference: output.reference !== null,
      valueDate: output.valueDate !== null,
      currency: output.currency !== null,
      senderName: output.senderName !== null,
      beneficiaryName: output.beneficiaryName !== null,
      beneficiaryIban: output.beneficiaryIban !== null,
      amount: output.amount !== null,
      totalDebited: output.totalDebited !== null,
    },
  };
}

function readCurrency(printed: string | null, normaliser: Normaliser): Currency | null {
  if (printed === null) return null;
  const normalised = applyChain(printed, chainFor(normaliser, FIELD_SPEC.currency));
  if (normaliser.currencyResolution === 'lexicon') return canonicalCurrency(normalised);
  const upper = normalised.trim().toUpperCase();
  return upper.length === 3 && isCurrency(upper) ? upper : null;
}
