import 'server-only';

import type { HallucinationIssue, HallucinationKind } from '@/lib/types';

/**
 * Post-generation hallucination detector (PROMPT-02).
 *
 * Scans LLM-generated section content for numeric values in four high-risk
 * categories (ROM degrees, MMT grades, billing minutes, goal percentages) and
 * flags any number that does NOT appear in what the model was given: the quick
 * notes and any background context. Flag-and-continue UX — we never block
 * generation; the UI renders a warning so the clinician reviews before saving.
 *
 * See §7.2 of https://github.com/Matthew-Nelson/flash-note/blob/bac14f6460a91f9ad03698ff66ab9ce0460ca7c3/.planning/phases/04-phi-storage/04-RESEARCH.md
 */

// Each pattern captures the whole number in group 1, decimals included, so
// "12.5°" is read as 12.5 and not as 5.

// Matches "120°", "12.5°", "110 deg", "45 degrees".
const ROM_PATTERN = /(\d+(?:\.\d+)?)\s*(?:°|(?:deg|degrees)\b)/gi;

// Matches "4/5", "3+/5", "5-/5"; group 1 is the grade. The lookahead skips
// dates such as "3/5/2026".
const MMT_PATTERN = /\b([0-5](?:\.\d+)?[+-]?)\s*\/\s*5\b(?!\/\d{2})/g;

// Matches "15 min", "30 minute", "45 minutes".
const BILLING_MIN_PATTERN = /(\d+(?:\.\d+)?)\s*(?:min|minute|minutes)\b/gi;

// Matches "75%", "100 %".
const PERCENT_PATTERN = /(\d+(?:\.\d+)?)\s*%/g;

/**
 * Extract every numeric token (and MMT-style grades like "4+/5") from the
 * clinician's input, building the "allowed numbers" whitelist. Numbers can
 * include decimals (e.g., "23.5").
 */
export function extractAllNumbers(text: string): Set<string> {
  const allowed = new Set<string>();

  // Plain decimal/integer numbers.
  for (const match of text.matchAll(/\d+(?:\.\d+)?/g)) {
    allowed.add(match[0]);
  }

  // MMT grades written as "4/5", "3+/5", "5-/5" — add both the grade-prefix
  // (e.g. "4", "3+", "5-") and the numeric prefix stripped of its sign ("3")
  // so either spelling in the output passes.
  for (const match of text.matchAll(/\b([0-5](?:\+|-)?)\s*\/\s*5\b/g)) {
    const grade = match[1];
    allowed.add(grade);
    allowed.add(grade.replace(/[+-]/g, ''));
  }

  // Signed grades written without "/5" ("quad 4+"). The lookahead keeps
  // "L4-5" and "4-way" from reading as "4-".
  for (const match of text.matchAll(/\b([0-5][+-])(?!\w)/g)) {
    allowed.add(match[1]);
  }

  return allowed;
}

function scanForPattern(
  section: { title: string; content: string },
  pattern: RegExp,
  kind: HallucinationKind,
  allowed: Set<string>,
): HallucinationIssue[] {
  const issues: HallucinationIssue[] = [];
  // Create a fresh copy so we don't share lastIndex state with the caller.
  const re = new RegExp(pattern.source, pattern.flags);
  for (const match of section.content.matchAll(re)) {
    const value = match[1];
    if (allowed.has(value)) continue;
    issues.push({
      kind,
      value,
      text: match[0],
      sectionTitle: section.title,
    });
  }
  return issues;
}

/**
 * Detect numeric hallucinations across the generated sections.
 *
 * @param input    - Everything the clinician supplied to the model (whitelist source).
 * @param sections - Generated section content to scan.
 * @returns An array of HallucinationIssue objects; empty if the output is clean.
 */
export function detectHallucinations(
  input: string,
  sections: { title: string; content: string }[],
): HallucinationIssue[] {
  const allowed = extractAllNumbers(input);

  return sections.flatMap((section) => [
    ...scanForPattern(section, ROM_PATTERN, 'rom_degrees', allowed),
    ...scanForPattern(section, MMT_PATTERN, 'mmt_grade', allowed),
    ...scanForPattern(section, BILLING_MIN_PATTERN, 'billing_minutes', allowed),
    ...scanForPattern(section, PERCENT_PATTERN, 'goal_percent', allowed),
  ]);
}
