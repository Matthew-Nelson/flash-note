-- 008_supported_claims_prompts.sql
--
-- The SOAP section instructions listed content such as "Progress toward
-- established goals" and "Compliance with home exercise program" without
-- saying it had to come from the clinician, so the model invented it.
--
-- Each section now says only what belongs in it. The billing, goal and alert
-- rules that were mixed into Objective and Assessment describe other response
-- fields, so they moved to web/src/server/prompts/system.ts.

UPDATE note_template_sections
SET prompt_instructions = $PROMPT$What the patient or caregiver reported:
- Symptoms: location, pain score, and what makes them better or worse
- Function: what the patient can and cannot do, in the patient's terms
- Change since the last visit and response to the last treatment
- How the home exercise program is going, if the patient reported it
- For a new problem: onset, mechanism, relevant history, prior level of function
- The patient's own goals

Keep each pain score with its activity or time. Something the therapist measured or observed belongs in Objective.$PROMPT$
WHERE id = '00000000-0000-0000-0000-000000000011';

UPDATE note_template_sections
SET prompt_instructions = $PROMPT$What the therapist measured, observed and did, in this order:
1. Tests and measures: range of motion, strength, special tests, palpation, gait, balance, functional tests, outcome measures. If the input gives an earlier value for the same measure, put it beside today's value
2. Treatment provided: each treatment as the therapist named it, with the body area, technique, grade, sets, repetitions, resistance, minutes and equipment they recorded
3. Skilled input: cues, assistance, corrections, and education, including any home exercise program given today and how the patient performed it
4. Response during or after treatment

State findings without interpreting them.$PROMPT$
WHERE id = '00000000-0000-0000-0000-000000000012';

UPDATE note_template_sections
SET prompt_instructions = $PROMPT$The therapist's clinical judgment, worded professionally, followed by the recorded facts that bear directly on it.

If the therapist recorded a judgment (diagnosis, impression, progress, prognosis, barriers, reason for skilled care, or anything after "A:"), lead with it and keep its strength: "possible" stays "possible". Do not add a judgment of your own beside it.

If the therapist recorded no judgment, write one to three factual sentences from the recorded information:
- The condition being treated, only as named in the input
- The main recorded impairments and the activities recorded as painful or limited
- Any change that has two comparable values, and the recorded response to treatment

Leave out any of these that the input lacks. Do not join two findings with a cause ("due to", "resulting in", "consistent with", "limiting") unless the therapist did. Do not write that an assessment is missing; put that in `alerts`.$PROMPT$
WHERE id = '00000000-0000-0000-0000-000000000013';

UPDATE note_template_sections
SET prompt_instructions = $PROMPT$Only what the therapist said will happen next:
- Visit frequency and duration
- What will be added, progressed, changed or rechecked, with any criteria given
- Home program changes, referrals, communication with other providers, follow-up or discharge instructions

Include a line only if the therapist stated it as a future action. Treatment, education or a home exercise program given today belongs in Objective and does not become a "Continue ..." line here. If no future action was recorded, write "Not documented."$PROMPT$
WHERE id = '00000000-0000-0000-0000-000000000014';
