import type { NoteType, Pronoun } from '@/lib/types';

/** Subjective, Objective, Assessment, Plan. */
type Soap = [string, string, string, string];

export interface SeedNote {
  daysAgo: number;
  noteType: NoteType;
  modality?: 'telehealth';
  minutes: number;
  quickNotes: string;
  soap: Soap;
  /** The clinician's Plan, changed on the review screen before saving. */
  reviewedPlan?: string;
  /** The Assessment, changed later on the saved note. */
  laterAssessment?: string;
  archived?: true;
}

export interface SeedPatient {
  firstName: string;
  lastName: string;
  dateOfBirth?: string;
  pronoun?: Pronoun;
  context?: string;
  archived?: true;
  notes: SeedNote[];
}

/**
 * Every person here is invented. Like the recruiter cases, a draft in `soap`
 * states only what its own shorthand or patient context records; `reviewedPlan`
 * is the clinician's and may add to it. Notes are oldest first.
 */
export const SEED_PATIENTS: SeedPatient[] = [
  {
    firstName: 'Dana',
    lastName: 'Demo (fictional)',
    dateOfBirth: '1981-04-12',
    pronoun: 'she/her',
    context: 'Fictional. Chronic LBP, desk job. No red flags. Goal: sit 60 min and lift 25 lb w/ pain 2/10 or less.',
    notes: [
      {
        daysAgo: 45, noteType: 'initial_eval', minutes: 45,
        quickNotes: `LBP x6 months, 6/10 w/ sitting >20 min. No leg sx. Desk job.
Lumbar flex 50% w/ pain, ext 75%. SLR neg B. Hip abd 4-/5 B. Plank 15 sec.
TE 15 min: bridges, bird dogs. MT 10 min: lumbar PA mobs gr III. HEP given.
A: mechanical LBP, weak core + hips. P: 2x/wk x6 wks.`,
        soap: [
          'Patient reports low back pain for 6 months, rated 6/10 when sitting longer than 20 minutes. Denies leg symptoms. Patient has a desk job.',
          'Lumbar flexion 50% with pain; extension 75%. Straight leg raise negative bilaterally. Hip abduction strength 4-/5 bilaterally. Plank hold 15 seconds.\n\nTherapeutic exercise (15 min): bridges and bird dogs. Manual therapy (10 min): grade III lumbar posterior-anterior mobilizations. Home exercise program provided.',
          'Mechanical low back pain with core and hip weakness.',
          '- Physical therapy 2 times per week for 6 weeks',
        ],
        reviewedPlan: '- Physical therapy 2 times per week for 6 weeks\n- Home exercise program daily\n- Reassess sitting tolerance in 4 weeks',
      },
      {
        daysAgo: 38, noteType: 'daily_note', minutes: 40,
        quickNotes: `Pain 5/10. Did HEP 5 days. Sat 25 min at work before pain.
TE 25 min: bridges 3x10, bird dogs 3x8, side planks 3x15 sec. MT 10 min: lumbar mobs gr III.
Tolerated well. P: cont, add hip hinge next visit.`,
        soap: [
          'Patient rates pain 5/10. Completed the home exercise program on 5 days. Sat for 25 minutes at work before onset of pain.',
          'Therapeutic exercise (25 min): bridges 3x10, bird dogs 3x8 and side planks 3x15 seconds. Manual therapy (10 min): grade III lumbar mobilizations.',
          'Patient tolerated treatment well.',
          '- Continue plan of care\n- Add hip hinge training next visit',
        ],
      },
      {
        daysAgo: 31, noteType: 'daily_note', minutes: 40,
        quickNotes: `Pain 4/10. Sore 1 day after last visit, resolved.
TE 15 min: planks 3x20 sec, band walks 3x10. TA 23 min: hip hinge w/ dowel, 10 lb box lift 3x8. Needs cues for neutral spine.
P: progress lifting load.`,
        soap: [
          'Patient rates pain 4/10. Reports soreness for 1 day after the last visit, now resolved.',
          'Therapeutic exercise (15 min): planks 3x20 seconds and band walks 3x10. Therapeutic activities (23 min): hip hinge with dowel and 10 lb box lift 3x8. Patient required cues to maintain a neutral spine.',
          'Patient needs cueing for neutral spine during lifting.',
          '- Progress lifting load',
        ],
        laterAssessment: 'Patient needs cueing for neutral spine during lifting. Post-treatment soreness resolved within 1 day.',
      },
      {
        daysAgo: 24, noteType: 'daily_note', minutes: 40, archived: true,
        quickNotes: 'Entered twice by mistake. Pain 3/10. TE 20 min: planks, bridges. P: cont.',
        soap: [
          'Patient rates pain 3/10.',
          'Therapeutic exercise (20 min): planks and bridges.',
          'Pain is 3/10 today.',
          '- Continue plan of care',
        ],
      },
      {
        daysAgo: 3, noteType: 'progress_note', minutes: 45,
        quickNotes: `Pain 2/10. Sits 50 min. Lifted groceries w/o pain.
Lumbar flex 90%, no pain. Hip abd 4+/5 B. Plank 45 sec. Box lift 20 lb 3x8 good form.
TE 20 min: planks, band walks. TA 18 min: floor-to-waist lifts.
A: progressing, sitting + lifting goals not met yet. P: 1x/wk x4 wks.`,
        soap: [
          'Patient rates pain 2/10. Able to sit for 50 minutes. Lifted groceries without pain.',
          'Lumbar flexion 90% without pain. Hip abduction strength 4+/5 bilaterally. Plank hold 45 seconds. Box lift of 20 lb, 3x8, with good form.\n\nTherapeutic exercise (20 min): planks and band walks. Therapeutic activities (18 min): floor-to-waist lifts.',
          'Patient is progressing. Goals of sitting for 60 minutes and lifting 25 lb are not yet met.',
          '- Physical therapy 1 time per week for 4 weeks',
        ],
      },
    ],
  },
  {
    firstName: 'Riley',
    lastName: 'Rehearsal (fictional)',
    dateOfBirth: '2001-09-30',
    pronoun: 'they/them',
    context: 'Fictional. L ACL reconstruction, hamstring graft. Goal: return to rec soccer.',
    notes: [
      {
        daysAgo: 60, noteType: 'initial_eval', minutes: 50,
        quickNotes: `2 wks post-op L ACLR. Pain 4/10. Brace + 1 crutch.
Knee flex L 85°, R 140°. Ext L lacks 5°. Quad lag 10°. Mod effusion. Incisions clean.
TE 20 min: quad sets, heel slides, SLR in brace. HEP given.
A: expected post-op deficits. P: 2x/wk x12 wks per protocol.`,
        soap: [
          'Patient is 2 weeks post left ACL reconstruction. Pain rated 4/10. Using a brace and one crutch.',
          'Knee flexion: left 85°, right 140°. Left knee lacks 5° of extension. Quadriceps lag of 10°. Moderate effusion. Incisions are clean.\n\nTherapeutic exercise (20 min): quad sets, heel slides and straight leg raises in brace. Home exercise program provided.',
          'Expected post-operative deficits.',
          '- Physical therapy 2 times per week for 12 weeks per protocol',
        ],
      },
      {
        daysAgo: 46, noteType: 'daily_note', minutes: 45,
        quickNotes: `4 wks post-op. Pain 2/10, off crutch. Knee flex L 110°, full ext. Trace effusion.
TE 25 min: mini squats, bike, step-ups 4 in. NMR 12 min: SLS, weight shifts.
A: improving. P: progress closed chain.`,
        soap: [
          'Patient is 4 weeks post-op. Pain rated 2/10. No longer using a crutch.',
          'Left knee flexion 110° with full extension. Trace effusion.\n\nTherapeutic exercise (25 min): mini squats, bike and 4-inch step-ups. Neuromuscular re-education (12 min): single-leg stance and weight shifts.',
          'Patient is improving.',
          '- Progress closed-chain exercise',
        ],
      },
      {
        daysAgo: 25, noteType: 'daily_note', minutes: 50,
        quickNotes: `7 wks post-op. No pain at rest, 1/10 w/ stairs. Knee flex L 130°.
TE 30 min: leg press, split squats 3x8, HS curls. NMR 15 min: SLS on foam, no valgus.
P: cont strength. No running yet.`,
        soap: [
          'Patient is 7 weeks post-op. No pain at rest; 1/10 with stairs.',
          'Left knee flexion 130°.\n\nTherapeutic exercise (30 min): leg press, split squats 3x8 and hamstring curls. Neuromuscular re-education (15 min): single-leg stance on foam without valgus.',
          'No valgus during single-leg stance on foam.',
          '- Continue strengthening\n- No running yet',
        ],
        reviewedPlan: '- Continue strengthening\n- No running yet; discuss the timeline with the surgeon',
      },
      {
        daysAgo: 1, noteType: 'progress_note', minutes: 50,
        quickNotes: `10 wks post-op. No pain w/ ADLs. Wants to jog.
Knee ROM L = R. No effusion. Quad strength L 75% of R. SL squat x8, mild trunk lean.
TE 30 min: leg press, SL squats, step-downs. NMR 10 min: perturbations.
A: ROM restored, quad strength still limits jogging. P: cont 2x/wk, retest quad in 3 wks.`,
        soap: [
          'Patient is 10 weeks post-op. No pain with activities of daily living. Wants to begin jogging.',
          'Left knee range of motion equals the right. No effusion. Left quadriceps strength is 75% of the right. Single-leg squat x8 with mild trunk lean.\n\nTherapeutic exercise (30 min): leg press, single-leg squats and step-downs. Neuromuscular re-education (10 min): perturbation training.',
          'Range of motion is restored. Quadriceps strength still limits a return to jogging.',
          '- Continue 2 times per week\n- Retest quadriceps strength in 3 weeks',
        ],
      },
    ],
  },
  {
    firstName: 'Terry',
    lastName: 'Testcase (fictional)',
    dateOfBirth: '1967-01-22',
    pronoun: 'he/him',
    context: 'Fictional. R rotator cuff tendinopathy, R handed. Goal: reach overhead w/o pain.',
    notes: [
      {
        daysAgo: 90, noteType: 'initial_eval', minutes: 45,
        quickNotes: `R shoulder pain 3 months, 7/10 overhead, wakes at night.
Flex R 130°, L 170°. ER R 4-/5. Hawkins + R.
TE 15 min: isometric ER, scap retraction. MT 10 min: post GH mobs gr II. HEP given.
A: R RC tendinopathy. P: 2x/wk x8 wks.`,
        soap: [
          'Patient reports right shoulder pain for 3 months, rated 7/10 with overhead reaching. Pain wakes the patient at night.',
          'Shoulder flexion: right 130°, left 170°. Right external rotation strength 4-/5. Hawkins test positive on the right.\n\nTherapeutic exercise (15 min): isometric external rotation and scapular retraction. Manual therapy (10 min): grade II posterior glenohumeral mobilizations. Home exercise program provided.',
          'Right rotator cuff tendinopathy.',
          '- Physical therapy 2 times per week for 8 weeks',
        ],
      },
      {
        daysAgo: 76, noteType: 'daily_note', minutes: 40,
        quickNotes: `Pain 5/10 overhead. Sleeping better. Flex R 145°.
TE 28 min: band ER 3x12, rows 3x12, wall slides. MT 10 min: GH mobs gr III.
A: improving. P: add light overhead work.`,
        soap: [
          'Patient rates pain 5/10 with overhead reaching. Reports sleeping better.',
          'Right shoulder flexion 145°.\n\nTherapeutic exercise (28 min): band external rotation 3x12, rows 3x12 and wall slides. Manual therapy (10 min): grade III glenohumeral mobilizations.',
          'Patient is improving.',
          '- Add light overhead exercise',
        ],
      },
      {
        daysAgo: 55, noteType: 'progress_note', minutes: 45,
        quickNotes: `Pain 2/10 overhead, sleeps through night. Flex R 162°. ER R 4+/5. Hawkins neg.
TE 30 min: DB press 5 lb 3x10, ER at 90°. A: progressing well. P: 1x/wk x4 wks, then d/c.`,
        soap: [
          'Patient rates pain 2/10 with overhead reaching. Sleeps through the night.',
          'Right shoulder flexion 162°. Right external rotation strength 4+/5. Hawkins test negative.\n\nTherapeutic exercise (30 min): dumbbell press 5 lb 3x10 and external rotation at 90°.',
          'Patient is progressing well.',
          '- Physical therapy 1 time per week for 4 weeks, then discharge',
        ],
      },
      {
        daysAgo: 27, noteType: 'discharge', minutes: 40,
        quickNotes: `No pain overhead x2 wks. Painted ceiling w/o sx. Flex R 170°. ER R 5/5.
TE 25 min: reviewed final HEP, bands issued. A: goal met. P: d/c to HEP 3x/wk. Call if sx return.`,
        soap: [
          'Patient reports no pain with overhead reaching for 2 weeks. Painted a ceiling without symptoms.',
          'Right shoulder flexion 170°. Right external rotation strength 5/5.\n\nTherapeutic exercise (25 min): reviewed final home exercise program. Resistance bands issued.',
          'Goal of reaching overhead without pain is met.',
          '- Discharge to home exercise program 3 times per week\n- Patient to call if symptoms return',
        ],
      },
    ],
  },
  {
    firstName: 'Pat',
    lastName: 'Placeholder (fictional)',
    dateOfBirth: '1954-11-08',
    context: 'Fictional. R TKA. Lives alone, 12 stairs at home. Goal: stairs w/o rail, walk 1 mile.',
    notes: [
      {
        daysAgo: 12, noteType: 'initial_eval', minutes: 50,
        quickNotes: `3 wks s/p R TKA. Pain 5/10, worse at night. Uses cane.
Knee flex R 90°, ext lacks 8°. Quad 3+/5. TUG 18 sec w/ cane. Incision healed.
TE 20 min: heel slides, quad sets, sit-to-stand. GT 10 min: cane, heel strike. HEP given.
A: stiffness + weakness, fall risk. P: 3x/wk x4 wks.`,
        soap: [
          'Patient is 3 weeks post right total knee arthroplasty. Pain rated 5/10, worse at night. Uses a cane.',
          'Right knee flexion 90°; lacks 8° of extension. Quadriceps strength 3+/5. Timed Up and Go 18 seconds with cane. Incision is healed.\n\nTherapeutic exercise (20 min): heel slides, quad sets and sit-to-stand. Gait training (10 min): cane use and heel strike. Home exercise program provided.',
          'Knee stiffness and weakness with fall risk.',
          '- Physical therapy 3 times per week for 4 weeks',
        ],
      },
      {
        daysAgo: 5, noteType: 'daily_note', minutes: 45,
        quickNotes: `Pain 3/10. Knee flex R 102°, ext lacks 4°. No falls.
TE 23 min: bike, step-ups 4 in, sit-to-stand 3x8. GT 12 min: stairs w/ rail, step-to.
Fatigued at end. A: motion improving. P: work on reciprocal stairs.`,
        soap: [
          'Patient rates pain 3/10. Reports no falls.',
          'Right knee flexion 102°; lacks 4° of extension.\n\nTherapeutic exercise (23 min): bike, 4-inch step-ups and sit-to-stand 3x8. Gait training (12 min): stairs with rail using a step-to pattern. Patient was fatigued at the end of the session.',
          'Knee motion is improving.',
          '- Work on reciprocal stair climbing',
        ],
      },
    ],
  },
  {
    firstName: 'Morgan',
    lastName: 'Mockup (fictional)',
    pronoun: 'other',
    context: 'Fictional. Neck pain and headaches, remote worker.',
    notes: [
      {
        daysAgo: 16, noteType: 'initial_eval', modality: 'telehealth', minutes: 40,
        quickNotes: `Video visit. Neck pain 5/10, HA 3x/wk x2 months. Laptop 8 hr/day. No arm sx, no dizziness.
AROM rot L 60°, R 45° (visual est). Forward head.
TE 15 min: chin tucks, upper trap stretch. Self-care 10 min: workstation setup.
A: neck pain w/ HA, posture related. P: 1x/wk x6 wks, video ok.`,
        soap: [
          'Patient seen by video. Reports neck pain rated 5/10 and headaches 3 times per week for 2 months. Works on a laptop 8 hours per day. Denies arm symptoms and dizziness.',
          'Cervical rotation by visual estimate: left 60°, right 45°. Forward head posture.\n\nTherapeutic exercise (15 min): chin tucks and upper trapezius stretch. Self-care training (10 min): workstation setup.',
          'Neck pain with headaches, related to posture.',
          '- Physical therapy 1 time per week for 6 weeks; video visits are appropriate',
        ],
      },
      {
        daysAgo: 9, noteType: 'daily_note', modality: 'telehealth', minutes: 30,
        quickNotes: `Video. 1 HA this wk. Neck 3/10. Raised monitor. R rot 55° visual.
TE 25 min: chin tucks w/ band, prone Y/T. A: improving. P: next visit in clinic.`,
        soap: [
          'Patient seen by video. Reports 1 headache this week and neck pain rated 3/10. Has raised the monitor.',
          'Right cervical rotation 55° by visual estimate.\n\nTherapeutic exercise (25 min): chin tucks with band and prone Y and T.',
          'Patient is improving.',
          '- Next visit in clinic',
        ],
      },
    ],
  },
  { firstName: 'Jordan', lastName: 'Newintake (fictional)', dateOfBirth: '1990-06-17', notes: [] },
  {
    firstName: 'Alex',
    lastName: 'Archived (fictional)',
    dateOfBirth: '1975-02-03',
    context: 'Fictional. L plantar fasciitis.',
    archived: true,
    notes: [
      {
        daysAgo: 120, noteType: 'discharge', minutes: 30,
        quickNotes: 'No heel pain x3 wks. Walks 3 miles. TE 20 min: reviewed calf HEP. A: goals met. P: d/c to HEP.',
        soap: [
          'Patient reports no heel pain for 3 weeks. Walks 3 miles.',
          'Therapeutic exercise (20 min): reviewed calf home exercise program.',
          'Goals met.',
          '- Discharge to home exercise program',
        ],
      },
    ],
  },
];

/** The app also allows a note that is not linked to a patient. */
export const UNLINKED_NOTE: SeedNote = {
  daysAgo: 0, noteType: 'daily_note', minutes: 30,
  quickNotes: 'Walk-in. L calf tight after hike, 2/10. TE 15 min: calf stretch, heel raises 2x15. P: HEP, f/u prn.',
  soap: [
    'Patient seen as a walk-in. Reports left calf tightness after a hike, rated 2/10.',
    'Therapeutic exercise (15 min): calf stretch and heel raises 2x15.',
    'Left calf tightness after a hike.',
    '- Home exercise program\n- Follow up as needed',
  ],
};
