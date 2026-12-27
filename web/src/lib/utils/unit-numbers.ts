import type { HallucinationKind } from '@/lib/types';

// Each pattern captures the whole number in group 1, decimals included, so
// "12.5°" is read as 12.5 and not as 5. The (?<!\d) changes no match: it stops
// a long run of digits from being rescanned from every digit in it.
const PATTERNS: Record<HallucinationKind, RegExp> = {
  // Matches "120°", "12.5°", "110 deg", "45-degree".
  rom_degrees: /(?<!\d)(\d+(?:\.\d+)?)[\s-]*(?:°|(?:deg|degrees?)\b)/gi,

  // Matches "4/5", "3+/5", "5-/5"; group 1 is the grade. The lookahead skips
  // dates such as "3/5/2026".
  mmt_grade: /\b([0-5](?:\.\d+)?[+-]?)\s*\/\s*5\b(?!\/\d{2})/g,

  // Matches "15 min", "30 mins", "45-minute".
  billing_minutes: /(?<!\d)(\d+(?:\.\d+)?)[\s-]*(?:mins?|minutes?)\b/gi,

  // Matches "75%", "100 %".
  goal_percent: /(?<!\d)(\d+(?:\.\d+)?)\s*%/g,
};

/**
 * Find the numbers of one kind in a section. Generation uses this to flag
 * numbers and the review screen to tell whether a flagged one is still there,
 * so both read the same spellings.
 */
export function findUnitNumbers(
  content: string,
  kind: HallucinationKind,
): { value: string; text: string }[] {
  return Array.from(content.matchAll(PATTERNS[kind]), (match) => ({
    value: match[1],
    text: match[0],
  }));
}
