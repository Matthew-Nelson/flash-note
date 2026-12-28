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
At IE: stairs pain 6/10. Limping, mild swelling. DF R 4°, L 12°. Eversion R 4-/5. SLS R 8 sec, L 30 sec.
STG (4 wks): R SLS 20 sec; stairs pain 2/10 or less.
LTG (8 wks): run 2 miles w/ pain 2/10 or less.`;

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
    quickNotes: `34 yo runner, rolled R ankle 10 days ago. Can't run, stairs hurt 6/10. Wants to run again.
Limping, mild swelling. DF R 4°, L 12°. Eversion R 4-/5. SLS R 8 sec, L 30 sec.
TE 15 min: ankle AROM, isometrics. MT 10 min: ankle jt mobs gr II. HEP given.
A: gr II R lat ankle sprain. Stiff, weak, poor balance. Good prognosis.
P: 2x/wk x8 wks. STG 4 wks: R SLS 20 sec, stairs 2/10 or less. LTG 8 wks: run 2 miles, 2/10 or less.`,
    content: soapContent(
      'Patient is a 34-year-old runner who rolled the right ankle 10 days ago. X-ray was negative for fracture. Patient cannot run and has 6/10 pain on stairs. Patient wants to return to running.',
      `Patient walks with a limp. Mild swelling is present. Ankle dorsiflexion: right 4°, left 12°. Right ankle eversion strength: 4-/5. Single-leg stance: right 8 seconds, left 30 seconds.

Therapeutic exercise (15 min): ankle AROM and isometric exercises. Manual therapy (10 min): grade II ankle joint mobilizations. Home exercise program provided.`,
      'Grade II right lateral ankle sprain with stiffness, weakness and poor balance. Good prognosis.',
      `- Physical therapy 2 times per week for 8 weeks
- Short-term goals (4 weeks): right single-leg stance to 20 seconds; stairs with pain of 2/10 or less
- Long-term goal (8 weeks): run 2 miles with pain of 2/10 or less`,
    ),
  },
  {
    daysBeforeSignup: 4,
    noteType: 'progress_note',
    patientContext: BASELINE_CONTEXT,
    quickNotes: `Visit 8. Stairs 1/10. Jogged 5 min, 3/10 pain, fine next day.
No limp or swelling. DF R 10°. Eversion R 4+/5. SLS R 22 sec.
TE 20 min: heel raises 3x10, band eversion 3x12. NMR 15 min: SLS on foam, step-downs. MT 8 min: ankle jt mobs.
A: STGs met. Pain still limits running. Needs PT to progress impact + fix step-down form.
P: 2x/wk x4 wks. Add hops, then walk-jog.`,
    content: soapContent(
      'Patient seen for visit 8. Pain on stairs is 1/10, compared with 6/10 at initial evaluation. Patient jogged for 5 minutes with 3/10 pain and felt fine the next day.',
      `No limp or swelling; both were present at initial evaluation. Right ankle dorsiflexion is 10°, compared with 4° at initial evaluation. Right ankle eversion strength is 4+/5, compared with 4-/5 at initial evaluation. Right single-leg stance is 22 seconds, compared with 8 seconds at initial evaluation.

Therapeutic exercise (20 min): heel raises 3x10 and band-resisted eversion 3x12. Neuromuscular re-education (15 min): single-leg stance on foam and step-downs. Manual therapy (8 min): ankle joint mobilizations.`,
      'Both short-term goals are met: right single-leg stance is 22 seconds (goal 20 seconds) and pain on stairs is 1/10 (goal 2/10 or less). Pain still limits running, and the long-term goal of running 2 miles is not yet met. Patient needs skilled physical therapy to progress impact and correct step-down form.',
      `- Physical therapy 2 times per week for 4 weeks
- Add hops, then progress to walk-jog`,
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
    await createInitialVersions(client, note.id, visit.content, 'manual', user.id);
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
