import 'server-only';

/**
 * Zod schemas for structured LLM output.
 *
 * These schemas define the expected structure of PT SOAP notes and are used:
 * 1. For JSON mode with Gemini (responseJsonSchema)
 * 2. For tool use with Claude (input_schema)
 * 3. For runtime validation of parsed responses
 */

import { z } from 'zod';

/**
 * Suggested CPT code without time data.
 * Used when clinician mentions an intervention but doesn't provide explicit times.
 * This prevents hallucination of billing times while still providing value.
 */
export const SuggestedCodeSchema = z.object({
  cptCode: z
    .string()
    .describe('CPT code (e.g., "97110", "97140", "97530")'),
  description: z
    .string()
    .describe('Service description (e.g., "Therapeutic Exercise", "Manual Therapy")'),
});

export type SuggestedCode = z.infer<typeof SuggestedCodeSchema>;

/**
 * Billing charge entry for a single CPT code with verified time data.
 * ONLY used when clinician explicitly provides time in their notes.
 */
export const BillingChargeSchema = z.object({
  cptCode: z
    .string()
    .describe('CPT code (e.g., "97110", "97140", "97530")'),
  description: z
    .string()
    .describe('Service description (e.g., "Therapeutic Exercise", "Manual Therapy")'),
  minutes: z
    .number()
    .int()
    .min(1)
    .describe('Time spent in minutes - ONLY include if clinician explicitly stated time'),
  units: z
    .number()
    .int()
    .min(1)
    .describe('Billable units, allocated from the total timed minutes under the 8-minute rule'),
});

export type BillingCharge = z.infer<typeof BillingChargeSchema>;

/**
 * Goal status tracking for short-term and long-term goals.
 *
 * Trust principle: Status can be inferred from language ("making progress" -> progressing),
 * but percentComplete should ONLY be included if the clinician explicitly states a percentage.
 */
export const GoalStatusSchema = z.object({
  description: z
    .string()
    .describe('Goal description (e.g., "Knee flexion >= 110 degrees")'),
  status: z
    .enum(['not_started', 'progressing', 'met', 'not_met', 'discontinued'])
    .describe(
      'Status the clinician stated: "making progress" -> progressing, "achieved" -> met, ' +
      '"not met" -> not_met, "stopped" -> discontinued. A goal with no stated status does not belong in this list',
    ),
  percentComplete: z
    .number()
    .int()
    .min(0)
    .max(100)
    .optional()
    .describe(
      'Percentage complete toward goal. ' +
      'ONLY include if clinician explicitly states a percentage (e.g., "75% toward goal"). ' +
      'NEVER estimate or hallucinate percentages - omit this field if not explicitly stated.',
    ),
});

export type GoalStatus = z.infer<typeof GoalStatusSchema>;

/**
 * Billing summary with two-tier output:
 *
 * Tier 1 (charges): ONLY populated when clinician provides explicit times
 *   - Full CPT codes with minutes and units
 *   - Calculated totals
 *
 * Tier 2 (suggestedCodes): ALWAYS populated when interventions are mentioned
 *   - CPT code and description only
 *   - NO time or unit data (prevents hallucination)
 *
 * This approach builds clinician trust by never fabricating billing times.
 */
export const BillingSummarySchema = z.object({
  // Tier 1: Only when explicit times are provided by clinician
  charges: z
    .array(BillingChargeSchema)
    .optional()
    .describe(
      'Individual CPT code charges with time and units. ' +
      'ONLY include if clinician explicitly stated times (e.g., "manual therapy 15 min"). ' +
      'NEVER estimate or hallucinate times.',
    ),
  totalTimedMinutes: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Total timed service minutes - only if charges are present'),
  totalUnits: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Total billable units - only if charges are present'),

  // Tier 2: Always when interventions are mentioned (even without times)
  suggestedCodes: z
    .array(SuggestedCodeSchema)
    .optional()
    .describe(
      'Suggested CPT codes based on interventions mentioned (without times). ' +
      'Include when therapist mentions interventions but does not specify times. ' +
      'Helps clinician identify correct codes to bill without fabricating time data.',
    ),

  suggestedModifiers: z
    .array(z.string())
    .optional()
    .describe('Modifiers the clinician input calls for (e.g., "GP" when it says the patient has Medicare)'),
});

export type BillingSummary = z.infer<typeof BillingSummarySchema>;

/**
 * Goals tracking section for progress notes.
 */
export const GoalsTrackingSchema = z.object({
  shortTerm: z
    .array(GoalStatusSchema)
    .optional()
    .describe('Short-term goals (typically 2-4 weeks)'),
  longTerm: z
    .array(GoalStatusSchema)
    .optional()
    .describe('Long-term goals (typically discharge goals)'),
});

export type GoalsTracking = z.infer<typeof GoalsTrackingSchema>;

/**
 * Full PT note output schema with SOAP sections, billing, goals, and alerts.
 *
 * This is the complete structured output from the LLM that powers the extension UI.
 */
export const PTNoteOutputSchema = z.object({
  // Core SOAP narrative sections
  subjective: z
    .string()
    .describe(
      'What the patient reported, as the clinician recorded it. "Not documented." if nothing was recorded',
    ),
  objective: z
    .string()
    .describe(
      'Recorded tests and measures, treatment provided, skilled input, and response to treatment',
    ),
  assessment: z
    .string()
    .describe(
      "The clinician's stated judgment with the recorded facts behind it, or a factual summary " +
      'of the recorded findings if no judgment was stated. Never a new clinical conclusion',
    ),
  plan: z
    .string()
    .describe(
      'Only future actions and goals the clinician stated. "Not documented." if none were stated',
    ),

  // Structured billing reference (displayed separately, not pasted into EMR billing)
  billing: BillingSummarySchema.optional().describe(
    'Billing summary for reference. Note: EMRs use structured entry (checkboxes/dropdowns) ' +
    'for billing, not text fields. This is for visual reference while clicking checkboxes.',
  ),

  // Goals tracking (when PT mentions progress toward goals)
  goals: GoalsTrackingSchema.optional().describe(
    'Goal status tracking, ONLY when the clinician states a goal and says how it is going',
  ),

  // Alerts for the therapist
  alerts: z
    .array(z.string())
    .optional()
    .describe(
      'What the clinician still needs to add for a complete note of this type, most important ' +
      'first, at most 4. Names the gap, never the clinical answer. Empty array if nothing is missing',
    ),

  // Uncertainty signals for clinician review
  uncertainAreas: z
    .array(z.string())
    .optional()
    .describe(
      'Input that can be read more than one way, and how it was read ' +
      '(e.g., "Unclear if \'15 min\' applies to manual therapy or the total session"). ' +
      'Not routine shorthand expansion, and not missing information, which belongs in alerts',
    ),
});

export type PTNoteOutput = z.infer<typeof PTNoteOutputSchema>;

/**
 * Clinical settings that affect documentation priorities.
 * Different settings have unique requirements (e.g., homebound justification for home health).
 */
export type ClinicalSetting =
  | 'outpatient' // Default - private practice, ortho clinic
  | 'post_surgical' // Protocol-driven, precautions
  | 'home_health' // Homebound status required
  | 'snf' // Skilled nursing facility
  | 'acute_care' // Hospital - brief, focused
  | 'pediatric'; // Developmental focus

/**
 * Convert PTNoteOutputSchema to JSON Schema for LLM APIs.
 *
 * @returns JSON Schema object suitable for:
 *   - Gemini: generationConfig.responseJsonSchema
 *   - Claude: tools[].input_schema
 *
 * @deprecated Use `buildPTNoteOutputSchema(sectionIds)` from the assemble module
 *   to support template-driven dynamic section IDs (Plan 04-03). This function
 *   remains for the legacy fixed-SOAP schema used by existing tests and by the
 *   LLM provider constructor during transitional calls. The template-driven
 *   path (generateNote) passes an explicit schema at request time.
 */
export function getPTNoteJsonSchema(): Record<string, unknown> {
  // draft-07 matches what zod-to-json-schema emitted before the Zod 4
  // migration; reused sub-schemas are inlined by default, so no $ref/$defs.
  const schema = z.toJSONSchema(PTNoteOutputSchema, { target: 'draft-07' });
  // As optional fields these were often skipped, even with gaps in the note or
  // recorded minutes. The Zod schema keeps them optional so a response without
  // them is not lost.
  return { ...schema, required: [...(schema.required ?? []), 'billing', 'alerts'] };
}

/**
 * Build a Zod schema for template-driven LLM responses keyed by dynamic
 * section UUIDs (Plan 04-03 / PROMPT-03).
 *
 * The returned schema validates a response shape:
 *   {
 *     sections: { "<sectionId1>": "content…", "<sectionId2>": "content…", … },
 *     billing?: {...}, goals?: {...}, alerts?: [...], uncertainAreas?: [...],
 *   }
 *
 * This replaces the hardcoded subjective/objective/assessment/plan keys used by
 * PTNoteOutputSchema. Callers pass the section IDs from the currently loaded
 * template; every ID must be present in the response.
 */
export function buildPTNoteOutputSchema(sectionIds: string[]): z.ZodType<{
  sections: Record<string, string>;
  billing?: BillingSummary;
  goals?: GoalsTracking;
  alerts?: string[];
  uncertainAreas?: string[];
}> {
  const sectionsShape = z
    .record(z.string(), z.string())
    .refine(
      (value) => sectionIds.every((id) => typeof value[id] === 'string'),
      'sections missing one or more required section IDs',
    );

  return z.object({
    sections: sectionsShape,
    billing: BillingSummarySchema.optional(),
    goals: GoalsTrackingSchema.optional(),
    alerts: z.array(z.string()).optional(),
    uncertainAreas: z.array(z.string()).optional(),
  });
}

/**
 * Validate a parsed response against the PTNoteOutputSchema.
 *
 * @param data - Parsed JSON from LLM response
 * @returns Validated PTNoteOutput
 * @throws ZodError if validation fails
 */
export function validatePTNoteOutput(data: unknown): PTNoteOutput {
  return PTNoteOutputSchema.parse(data);
}

/**
 * Safely validate a parsed response, returning null on failure.
 *
 * @param data - Parsed JSON from LLM response
 * @returns Validated PTNoteOutput or null if invalid
 */
export function safeParsePTNoteOutput(data: unknown): PTNoteOutput | null {
  const result = PTNoteOutputSchema.safeParse(data);
  return result.success ? result.data : null;
}
