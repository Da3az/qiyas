/**
 * Formatting, with the numbering system pinned explicitly everywhere.
 *
 * **A bare locale tag is not safe here.** `Intl` resolves the numbering system
 * from the runtime's bundled ICU data, and those defaults are ICU-version
 * dependent and have changed. `new Intl.NumberFormat('ar')` can render
 * Arabic-Indic digits on one runtime and Western digits on another, which
 * would silently change what the dashboard shows after an upgrade — and on a
 * page whose whole subject is digit handling, that is the worst possible place
 * for it to happen.
 *
 * So every formatter below carries `-u-nu-latn` or `-u-nu-arab` as a
 * deliberate choice, and the choice is visible in the code.
 */

/** Western digits, always, for anything a reader compares across rows. */
const LATN = 'en-US-u-nu-latn';
/** Arabic-Indic digits, used only where the UI is deliberately showing them. */
export const ARABIC_INDIC_LOCALE = 'ar-SA-u-nu-arab';

const percentFormatter = new Intl.NumberFormat(LATN, {
  style: 'percent',
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

const pointsFormatter = new Intl.NumberFormat(LATN, {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

const costFormatter = new Intl.NumberFormat(LATN, {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 5,
  maximumFractionDigits: 5,
});

const integerFormatter = new Intl.NumberFormat(LATN, { maximumFractionDigits: 0 });

export function percent(value: number): string {
  return percentFormatter.format(value);
}

/**
 * An accuracy figure and its interval, together.
 *
 * There is no function here that formats one without the other, on purpose: a
 * point estimate printed alone is the thing this project exists to stop
 * publishing.
 */
export function withInterval(value: number, halfWidthPoints: number): string {
  if (!Number.isFinite(halfWidthPoints)) return `${percent(value)} (interval unavailable)`;
  return `${percent(value)} ±${pointsFormatter.format(halfWidthPoints)}`;
}

export function cost(value: number): string {
  return costFormatter.format(value);
}

export function integer(value: number): string {
  return integerFormatter.format(value);
}

export function milliseconds(value: number): string {
  if (value < 1_000) return `${integerFormatter.format(value)} ms`;
  return `${pointsFormatter.format(value / 1_000)} s`;
}

/** Shortened hash, for a table cell. The full value lives in the evidence file. */
export function shortHash(value: string): string {
  return value.slice(0, 12);
}
