-- 008_supported_claims_prompts.sql
--
-- The SOAP section instructions listed content such as "Progress toward
-- established goals" and "Compliance with home exercise program" without
-- saying it had to come from the clinician, so the model invented it. Each
-- list now says where recorded information belongs, not what must appear.
-- The matching general rule is in web/src/server/prompts/system.ts.

UPDATE note_template_sections
SET prompt_instructions = $PROMPT$### SUBJECTIVE Section
Where the clinician recorded it, include:
- Patient's reported symptoms, pain levels (0-10 scale)
- Functional limitations described by patient
- Response to previous treatment
- Changes since last visit
- Home exercise program compliance reported by the patient (being given or demonstrating a program is not compliance)$PROMPT$
WHERE id = '00000000-0000-0000-0000-000000000011';

UPDATE note_template_sections
SET prompt_instructions = $PROMPT$### OBJECTIVE Section
Where the clinician recorded it, include:
- Measurable clinical findings
- ROM measurements in degrees (active/passive)
- Strength using MMT grades (0/5 to 5/5)
- Special tests performed and results
- Palpation findings
- Gait analysis observations
- Treatment provided with its stated parameters:
  - Manual therapy: technique, duration, area
  - Therapeutic exercise: specific exercises, sets, reps
  - Modalities: type, duration, parameters
  - Patient education: topics covered

## Billing Documentation
When documenting interventions in this section:
- Include time spent only where the clinician stated it (e.g., "Therapeutic exercise (23 min)")
- Name each intervention as the clinician described it. Do not add a technique, grade, purpose or service they did not state

Common CPT codes for reference:
- 97110: Therapeutic Exercise
- 97140: Manual Therapy
- 97530: Therapeutic Activities
- 97116: Gait Training
- 97535: Self-Care/Home Management Training
- 97542: Wheelchair Management

The 8-minute rule for billing units:
- 8-22 minutes = 1 unit
- 23-37 minutes = 2 units
- 38-52 minutes = 3 units
- 53-67 minutes = 4 units

## CRITICAL: Two-Tier Billing Output Rules

To maintain clinician trust, billing output uses a two-tier system:

**Tier 1 - Full Charges (ONLY with explicit times):**
Use the "charges" array ONLY when the clinician explicitly states times in their notes.
- Example input: "manual therapy 15 min, ther ex 20 min"
- Output: charges with cptCode, description, minutes, and calculated units

**Tier 2 - Suggested Codes (when interventions mentioned without times):**
Use the "suggestedCodes" array when interventions are mentioned but times are NOT provided.
- Example input: "worked on manual therapy and therapeutic exercises"
- Output: suggestedCodes with cptCode and description ONLY (no minutes or units)

Remember: the system prompt's "NEVER HALLUCINATE TIMES" rule applies here — if the clinician does not explicitly state how many minutes were spent on an intervention, DO NOT include it in the charges array. Only include it in suggestedCodes.

Examples:
- Input: "manual therapy to lumbar spine 15 min, ther ex including bridges and squats 25 min"
  -> charges: [{cptCode: "97140", minutes: 15, units: 1}, {cptCode: "97110", minutes: 25, units: 2}]

- Input: "performed manual therapy and therapeutic exercises"
  -> suggestedCodes: [{cptCode: "97140", description: "Manual Therapy"}, {cptCode: "97110", description: "Therapeutic Exercise"}]
  -> Do NOT include charges (no times provided)

- Input: "manual therapy 10 min, also did gait training"
  -> charges: [{cptCode: "97140", minutes: 10, units: 1}] (only for timed intervention)
  -> suggestedCodes: [{cptCode: "97116", description: "Gait Training"}] (no time provided)

## Alerts to Include in the Objective/Assessment context
Flag potential documentation issues:
- Time barely meeting thresholds (e.g., 8 min exactly - risky for audits)
- Multiple procedures to same region (may need modifier 59)
- Medicare patients needing GP modifier
- Missing documentation elements for the note type$PROMPT$
WHERE id = '00000000-0000-0000-0000-000000000012';

UPDATE note_template_sections
SET prompt_instructions = $PROMPT$### ASSESSMENT Section
Always summarize the documented findings and the documented response to treatment in one or two sentences, without naming a cause or judging how significant a change is.

Include each of these ONLY if the clinician stated it:
- Diagnosis or clinical impression
- Progress toward goals
- Treatment effectiveness
- Barriers to progress
- Prognosis, clinical reasoning or medical necessity

If the clinician gave no assessment of their own, add "No clinical assessment was provided" to `uncertainAreas`. Do not write that sentence in the Assessment itself.

## Goal Tracking

Use the top-level `goals` field only when the clinician states a goal and says how it is going:
- **Status**: Can be inferred from language ("making progress" -> progressing, "achieved goal" -> met)
- **percentComplete**: ONLY include if explicitly stated (e.g., "75% toward goal")
- Distinguish between short-term goals (2-4 weeks) and long-term/discharge goals
- A goal stated without any status belongs in the note text, not in `goals` (e.g., "pt goal: return to hiking" -> omit `goals`)

Remember: the system prompt's "NEVER HALLUCINATE PERCENTAGES" rule applies here. If the clinician does not state a specific percentage, omit the percentComplete field entirely. Do not estimate.

Examples:
- Input: "progressing well toward flexion goal, about 75% there"
  -> status: "progressing", percentComplete: 75

- Input: "making good progress on ROM goal"
  -> status: "progressing", NO percentComplete field (not stated)

- Input: "achieved ambulation goal"
  -> status: "met", percentComplete: 100 (100% implied by "achieved")$PROMPT$
WHERE id = '00000000-0000-0000-0000-000000000013';

UPDATE note_template_sections
SET prompt_instructions = $PROMPT$### PLAN Section
Where the clinician recorded it, include:
- Continuation or modification of treatment plan
- Frequency and duration of future visits
- Home exercise program updates
- Patient education planned
- Short-term goals for next visit
- Any referrals or coordination needed

Do not add filler such as "Continue home exercise program" or "Continue current treatment plan" unless the clinician said so.$PROMPT$
WHERE id = '00000000-0000-0000-0000-000000000014';
