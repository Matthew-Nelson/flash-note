import 'server-only';

import type { HallucinationIssue, HallucinationKind } from '@/lib/types';
import { findUnitNumbers } from '@/lib/utils/unit-numbers';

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

function scanForKind(
  section: { title: string; content: string },
  kind: HallucinationKind,
  allowed: Set<string>,
): HallucinationIssue[] {
  return findUnitNumbers(section.content, kind)
    .filter(({ value }) => !allowed.has(value))
    .map(({ value, text }) => ({ kind, value, text, sectionTitle: section.title }));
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
    ...scanForKind(section, 'rom_degrees', allowed),
    ...scanForKind(section, 'mmt_grade', allowed),
    ...scanForKind(section, 'billing_minutes', allowed),
    ...scanForKind(section, 'goal_percent', allowed),
  ]);
}
