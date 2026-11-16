import { describe, expect, it } from 'vitest';
import {
  applyChain,
  BIDI_CONTROLS,
  EXTENDED_ARABIC_INDIC_DIGITS,
  LOCALE_IDENTIFIER_CHAIN,
  LOCALE_NUMERIC_CHAIN,
  LOCALE_TEXT_CHAIN,
  NAIVE_TEXT_CHAIN,
  STEP_NAMES,
  STEPS,
} from './normalise.ts';

describe('digits', () => {
  it('converts Arabic-Indic digits U+0660-0669', () => {
    expect(STEPS.arabicIndicDigitsToWestern('١٢٣٤٥٦٧٨٩٠')).toBe('1234567890');
  });

  it('leaves extended Arabic-Indic digits alone, because they are Persian and Urdu', () => {
    // Converting U+06F0-06F9 would let the corpus contain a script Arabic
    // financial documents do not use, and the locale-fix delta would then
    // partly measure an artifact we introduced.
    expect(STEPS.arabicIndicDigitsToWestern(EXTENDED_ARABIC_INDIC_DIGITS)).toBe(
      EXTENDED_ARABIC_INDIC_DIGITS,
    );
  });
});

describe('separators', () => {
  it('maps the Arabic decimal separator to a point and the thousands separator to a comma', () => {
    expect(STEPS.arabicSeparatorsToWestern('١٢٬٥٠٠٫٠٠')).toBe('١٢,٥٠٠.٠٠');
  });

  it('requires separator mapping before grouping removal', () => {
    // Reversing the order leaves U+066C in the string for the parser to meet.
    const wrongOrder = applyChain('١٢٬٥٠٠٫٠٠', [
      'arabicIndicDigitsToWestern',
      'stripGroupingSeparators',
      'arabicSeparatorsToWestern',
    ]);
    expect(wrongOrder).toBe('12,500.00');
    expect(applyChain('١٢٬٥٠٠٫٠٠', LOCALE_NUMERIC_CHAIN)).toBe('12500.00');
  });

  it('strips non-breaking and thin spaces used as grouping', () => {
    expect(STEPS.stripGroupingSeparators('1 234 567 890')).toBe('1234567890');
  });
});

describe('bidi controls', () => {
  it('removes every control in the declared list', () => {
    const withControls = BIDI_CONTROLS.map((c) => `A${c}B`).join('');
    expect(STEPS.stripBidiControls(withControls)).toBe('AB'.repeat(BIDI_CONTROLS.length));
  });

  it('leaves U+FEFF alone, because it is a byte-order mark and not a bidi control', () => {
    expect(STEPS.stripBidiControls('A﻿B')).toBe('A﻿B');
  });
});

describe('Arabic letter folding', () => {
  it('strips tatweel', () => {
    expect(STEPS.stripTatweel('مــحمد')).toBe('محمد');
  });

  it('strips combining marks', () => {
    expect(STEPS.stripArabicDiacritics('مُحَمَّدٌ')).toBe('محمد');
  });

  it('folds alef variants, alef maqsura, ta marbuta and hamza carriers', () => {
    expect(applyChain('أحمد', LOCALE_TEXT_CHAIN)).toBe('احمد');
    expect(applyChain('إبراهيم', LOCALE_TEXT_CHAIN)).toBe('ابراهيم');
    expect(applyChain('على', LOCALE_TEXT_CHAIN)).toBe('علي');
    expect(applyChain('مكة', LOCALE_TEXT_CHAIN)).toBe('مكه');
    expect(applyChain('مسؤول', LOCALE_TEXT_CHAIN)).toBe('مسوول');
  });
});

describe('presentation forms', () => {
  it('folds Forms-B back to base letters', () => {
    // An OCR path emitting contextual glyphs instead of base letters fails
    // every exact match even though the rendered text is identical.
    expect(STEPS.arabicPresentationForms('ﻟﺎ')).toBe('لا');
  });

  it('expands lam-alef from one code point to two, shifting offsets', () => {
    // Named explicitly because it is the reason the fold is scoped rather than
    // global: anything holding character offsets into the string is invalidated.
    const ligature = 'ﻻ';
    expect(ligature).toHaveLength(1);
    expect(STEPS.arabicPresentationForms(ligature)).toHaveLength(2);
  });

  it('does not touch the byte-order mark at the top of the Forms-B block', () => {
    expect(STEPS.arabicPresentationForms('﻿')).toBe('﻿');
  });

  it('does not rewrite unrelated compatibility characters, unlike a global NFKC', () => {
    expect(STEPS.arabicPresentationForms('x²')).toBe('x²');
    expect(STEPS.nfkc('x²')).toBe('x2');
  });
});

describe('chains', () => {
  it('leaves an Arabic identifier unusable under the naive chain', () => {
    // This gap is the v2 intervention, and its size is the measurement.
    const printed = 'SA‏٠٣ ٨٠٠٠ ٠٠٠٠ ٦٠٨٠ ١٠١٦ ٧٥١٩';
    expect(applyChain(printed, LOCALE_IDENTIFIER_CHAIN)).toBe('SA0380000000608010167519');
    expect(applyChain(printed, NAIVE_TEXT_CHAIN)).not.toBe('SA0380000000608010167519');
  });

  it('exposes every step by name so a chain can be hashed', () => {
    expect(STEP_NAMES).toContain('arabicIndicDigitsToWestern');
    expect(STEP_NAMES.every((n) => typeof STEPS[n] === 'function')).toBe(true);
    for (const chain of [LOCALE_TEXT_CHAIN, LOCALE_NUMERIC_CHAIN, LOCALE_IDENTIFIER_CHAIN]) {
      for (const step of chain) expect(STEP_NAMES).toContain(step);
    }
  });

  it('is idempotent, so applying a chain twice cannot drift', () => {
    const input = '  أحمد‏  مُحَمَّد  ';
    const once = applyChain(input, LOCALE_TEXT_CHAIN);
    expect(applyChain(once, LOCALE_TEXT_CHAIN)).toBe(once);
  });
});
