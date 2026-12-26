import 'server-only';

import type pg from 'pg';

import { createClinicalNote, type CreateClinicalNoteInput } from '@/server/dal/clinical-notes';
import { createInitialVersions } from '@/server/dal/note-versions';
import { createPatient } from '@/server/dal/patients';
import { auditService } from '@/server/services/audit';
import { AuditAction, type User } from '@/server/types';

// Fixed IDs of the built-in SOAP template (migration 002).
const SOAP_TEMPLATE_ID = '00000000-0000-0000-0000-000000000001';

function soapContent(subjective: string, objective: string, assessment: string, plan: string) {
  return [
    { sectionId: '00000000-0000-0000-0000-000000000011', title: 'Subjective', content: subjective },
    { sectionId: '00000000-0000-0000-0000-000000000012', title: 'Objective', content: objective },
    { sectionId: '00000000-0000-0000-0000-000000000013', title: 'Assessment', content: assessment },
    { sectionId: '00000000-0000-0000-0000-000000000014', title: 'Plan', content: plan },
  ];
}

const REFERRAL_CONTEXT =
  'Fictional demo patient. Referred for R lateral ankle sprain, grade II. X-ray neg for fx.';

const BASELINE_CONTEXT = `${REFERRAL_CONTEXT}
At IE: pain 6/10 on stairs. Gait antalgic. Mild swelling R lateral ankle. DF AROM R 4°, L 12°. Eversion MMT R 4-/5, L 5/5. SLS eyes open R 8 s, L 30 s. LEFS 44/80.
STG (4 wks): R SLS 20 s; stairs w/ pain 2/10 or less.
LTG (8 wks): LEFS 70/80; run 2 miles w/ pain 2/10 or less.`;

// No date of birth: the shorthand states an age, which a fixed date would outgrow.
export const DEMO_PATIENT = {
  firstName: 'Sam',
  lastName: 'Sample (fictional)',
  context: BASELINE_CONTEXT,
};

type DemoVisit = { daysBeforeSignup: number } & Pick<
  CreateClinicalNoteInput,
  'noteType' | 'patientContext' | 'quickNotes' | 'content'
>;

/**
 * Oldest first. Written by hand under the rules in prompts/system.ts: a note
 * states only what its own shorthand or patient context records.
 */
export const DEMO_VISITS: DemoVisit[] = [
  {
    daysBeforeSignup: 32,
    noteType: 'initial_eval',
    patientContext: REFERRAL_CONTEXT,
    quickNotes: `34 yo recreational runner, rolled R ankle on trail run 10 days ago. PLOF I, ran 3x/wk. Now can't run, stairs hurt. Pain 6/10 stairs, 2/10 rest. Wants to get back to running.
Amb w/o AD, antalgic, ↓ stance time R. Mild swelling R lat ankle. TTP R ATFL. DF AROM R 4°, L 12°. Eversion MMT R 4-/5, L 5/5. SLS eyes open R 8 s, L 30 s. Ant drawer R + w/ mild laxity, firm end feel. LEFS 44/80.
Ther ex 15 min: ankle AROM DF/PF 2x15, isometric eversion 10x5 s, VC to avoid hip rotation. MT 10 min: talocrural jt mobs gr II. HEP issued: same ther ex, pt demo'd correctly. Pain 2/10 at rest after tx.
A: R lat ankle sprain gr II w/ ↓ DF, eversion weakness and balance deficit limiting stairs and running. Good prognosis.
STG 4 wks: R SLS 20 s, stairs w/ pain 2/10 or less. LTG 8 wks: LEFS 70/80, run 2 miles w/ pain 2/10 or less.
POC 2x/wk x8 wks: ther ex, manual, balance training.`,
    content: soapContent(
      'Patient is a 34-year-old recreational runner who rolled the right ankle on a trail run 10 days ago. X-ray was negative for fracture. Prior level of function was independent, running 3 times per week. Patient now cannot run and has pain on stairs. Pain is 6/10 on stairs and 2/10 at rest. Patient wants to get back to running.',
      `Patient ambulates without an assistive device with an antalgic gait and decreased stance time on the right. Mild swelling at the right lateral ankle. Tenderness to palpation at the right anterior talofibular ligament. Ankle dorsiflexion AROM: right 4°, left 12°. Ankle eversion strength: right 4-/5, left 5/5. Single-leg stance with eyes open: right 8 seconds, left 30 seconds. Right anterior drawer test is positive with mild laxity and a firm end feel. LEFS score is 44/80.

Therapeutic exercise (15 min): ankle dorsiflexion and plantarflexion AROM 2x15 and isometric eversion 10x5 seconds, with verbal cues to avoid hip rotation. Manual therapy (10 min): grade II talocrural joint mobilizations. Home exercise program issued with the same exercises; patient demonstrated them correctly. Pain was 2/10 at rest after treatment.`,
      'Grade II right lateral ankle sprain with decreased dorsiflexion, eversion weakness and a balance deficit, limiting stairs and running. Good prognosis. Right single-leg stance is 8 seconds, compared with 30 seconds on the left.',
      `- Physical therapy 2 times per week for 8 weeks with therapeutic exercise, manual therapy and balance training
- Short-term goals (4 weeks): right single-leg stance to 20 seconds; stairs with pain of 2/10 or less
- Long-term goals (8 weeks): LEFS score of 70/80; run 2 miles with pain of 2/10 or less`,
    ),
  },
  {
    daysBeforeSignup: 4,
    noteType: 'progress_note',
    patientContext: BASELINE_CONTEXT,
    quickNotes: `Visit 8, 4 wks since IE. Stairs 1/10. Jogged 5 min on treadmill, pain 3/10, sore that evening, fine next AM. HEP 5 days/wk. No giving way.
Gait no longer antalgic. No swelling. DF AROM R 10°, L 12°. Eversion MMT R 4+/5, L 5/5. SLS eyes open R 22 s, L 30 s. LEFS 61/80.
Ther ex 20 min: SL heel raises R 3x10, resisted eversion green band 3x12. NMR 15 min: SLS on foam 3x30 s w/ SBA, 6 in step-downs 2x10 w/ mirror + VC for medial knee drift, corrected by 2nd set. MT 8 min: talocrural jt mobs gr III for DF. Pain 1/10 after tx.
A: Good gains in DF, eversion strength and balance. Both STGs met. LTGs progressing, not met: LEFS 61, running limited to 5 min by pain. Needs skilled PT to progress impact loading safely and correct step-down mechanics before return to running.
P: 2x/wk x4 wks. Add double-leg hops next visit if step-downs stay pain-free. Start walk-jog intervals once hops are pain-free. Recheck LEFS in 4 wks.`,
    content: soapContent(
      'Patient seen for visit 8, 4 weeks since initial evaluation. Pain on stairs is 1/10, compared with 6/10 at initial evaluation. Patient jogged for 5 minutes on a treadmill with pain of 3/10, was sore that evening and felt fine the next morning. Patient does the home exercise program 5 days per week and reports no giving way.',
      `Gait is no longer antalgic. No swelling, compared with mild right lateral ankle swelling at initial evaluation. Right ankle dorsiflexion AROM is 10°, compared with 4° at initial evaluation; left is 12°. Right ankle eversion strength is 4+/5, compared with 4-/5 at initial evaluation; left is 5/5. Right single-leg stance with eyes open is 22 seconds, compared with 8 seconds at initial evaluation; left is 30 seconds. LEFS score is 61/80, compared with 44/80 at initial evaluation.

Therapeutic exercise (20 min): right single-leg heel raises 3x10 and resisted eversion with a green band 3x12. Neuromuscular re-education (15 min): single-leg stance on foam 3x30 seconds with standby assistance, and 6-inch step-downs 2x10 with a mirror and verbal cues for medial knee drift, which the patient corrected by the second set. Manual therapy (8 min): grade III talocrural joint mobilizations for dorsiflexion. Pain was 1/10 after treatment.`,
      'Good gains in dorsiflexion, eversion strength and balance. Both short-term goals are met: right single-leg stance is 22 seconds (goal 20 seconds) and pain on stairs is 1/10 (goal 2/10 or less). Long-term goals are progressing but not met: LEFS score is 61/80 (goal 70/80), and running is limited to 5 minutes by pain (goal 2 miles with pain of 2/10 or less). Patient needs skilled physical therapy to progress impact loading safely and correct step-down mechanics before returning to running.',
      `- Physical therapy 2 times per week for 4 weeks
- Add double-leg hops next visit if step-downs stay pain-free
- Start walk-jog intervals once hops are pain-free
- Recheck LEFS in 4 weeks`,
    ),
  },
];

/**
 * Give a new recruiter account one fictional patient with two saved visits, so
 * there is something to review without spending a generation attempt.
 *
 * Runs inside the registration transaction: an account exists with both cases
 * or not at all. The audit rows have no user_id because nobody performed these
 * actions; `targetUserId` names the account that received the records.
 */
export async function seedRecruiterCases(client: pg.PoolClient, user: User): Promise<void> {
  const owner = { userId: user.id, organizationId: user.organizationId };
  const provenance = { source: 'recruiter_demo_seed', targetUserId: user.id };

  const patient = await createPatient(owner, DEMO_PATIENT, client);
  await auditService.logWithClient(client, {
    userId: null,
    action: AuditAction.PATIENT_CREATED,
    status: 'SUCCESS',
    metadata: { ...provenance, patientId: patient.id },
  });

  for (const { daysBeforeSignup, ...visit } of DEMO_VISITS) {
    const note = await createClinicalNote(client, owner, {
      ...visit,
      patientId: patient.id,
      templateId: SOAP_TEMPLATE_ID,
      // Both offsets exceed a day, so the UTC date is in the past in every time zone.
      visitDate: new Date(Date.now() - daysBeforeSignup * 86_400_000).toISOString().slice(0, 10),
      modality: 'in_person',
    });
    await createInitialVersions(client, note.id, visit.content, user.id);
    await auditService.logWithClient(client, {
      userId: null,
      action: AuditAction.NOTE_SAVED,
      status: 'SUCCESS',
      metadata: {
        ...provenance,
        noteId: note.id,
        templateId: SOAP_TEMPLATE_ID,
        patientId: patient.id,
        noteType: visit.noteType,
        sectionCount: visit.content.length,
      },
    });
  }
}
