import { afterEach, describe, expect, it, vi } from 'vitest';

import '@/test/dal-helpers';
import { saveNoteSchema } from '@/lib/schemas/notes';
import { createPatientSchema } from '@/lib/schemas/patients';
import { countBillingUnits } from './note-generation/billing-units';
import { detectHallucinations, extractAllNumbers } from './note-generation/hallucination-detector';
import { DEMO_PATIENT, DEMO_VISITS, seedRecruiterCases } from './recruiter-cases';
import type pg from 'pg';
import type { User } from '@/server/types';

vi.mock('@/server/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const [initialVisit, followUp] = DEMO_VISITS;
if (!initialVisit || !followUp) throw new Error('Expected two demo visits');

const numbersIn = (text: string) => [...extractAllNumbers(text)];

describe('recruiter demo cases', () => {
  afterEach(() => vi.useRealTimers());

  it('names a patient the app would accept and nobody could mistake for a real one', () => {
    expect(createPatientSchema.parse(DEMO_PATIENT)).toEqual(DEMO_PATIENT);
    expect(DEMO_PATIENT.lastName).toContain('(fictional)');
    expect(DEMO_PATIENT.context).toMatch(/^Fictional demo patient\./);
  });

  it.each(DEMO_VISITS)('$noteType states no number missing from its shorthand or patient context', (visit) => {
    const recorded = `${visit.quickNotes}\n${visit.patientContext}`;
    expect(detectHallucinations(recorded, visit.content)).toEqual([]);
    // The detector covers four kinds of number. A hand-written note can be held to all of them.
    const allowed = extractAllNumbers(recorded);
    for (const { content } of visit.content) {
      expect(numbersIn(content).filter((number) => !allowed.has(number))).toEqual([]);
    }
  });

  it('carries first-visit baselines into the follow-up context without inventing any', () => {
    expect(followUp.patientContext).toBe(DEMO_PATIENT.context);
    const firstVisit = extractAllNumbers(initialVisit.quickNotes);
    expect(numbersIn(DEMO_PATIENT.context).filter((number) => !firstVisit.has(number))).toEqual([]);
    // The first visit's snapshot must not contain findings from the visit itself.
    expect(initialVisit.patientContext).not.toContain('At IE');
  });

  // Saved notes hold no billing, so this checks the minutes a biller would read from them.
  it.each([
    { visit: initialVisit, minutes: { '97110': 15, '97140': 10 }, totalTimedMinutes: 25 },
    { visit: followUp, minutes: { '97110': 20, '97112': 15, '97140': 8 }, totalTimedMinutes: 43 },
  ])('records $totalTimedMinutes timed minutes that bill one unit per service', ({ visit, minutes, totalTimedMinutes }) => {
    const charges = Object.entries(minutes).map(([cptCode, count]) => ({
      cptCode, description: cptCode, minutes: count, units: 1,
    }));
    // An alert would mean minutes missing from the shorthand, or a service with no unit.
    expect(countBillingUnits({ charges }, visit.quickNotes)).toEqual({
      billing: { charges, totalTimedMinutes, totalUnits: charges.length },
      alerts: [],
    });
    const objective = visit.content.find((section) => section.title === 'Objective');
    const inNote = [...(objective?.content ?? '').matchAll(/\((\d+) min\)/g)].map((match) => Number(match[1]));
    expect(inNote).toEqual(Object.values(minutes));
  });

  it('writes input a real save would accept, dated before signup in every time zone', async () => {
    // 1 January in UTC, still 31 December in the Americas.
    vi.useFakeTimers({ now: new Date('2027-01-01T03:00:00Z') });
    const patientId = '00000000-0000-4000-8000-0000000000aa';
    const inserted: unknown[][] = [];
    const sources: unknown[] = [];
    const query = vi.fn((sql: string, params: unknown[]) => {
      if (sql.includes('INSERT INTO patients')) return Promise.resolve({ rows: [{ id: patientId }] });
      if (sql.includes('INSERT INTO clinical_notes')) {
        inserted.push(params);
        return Promise.resolve({ rows: [{
          id: '00000000-0000-4000-8000-0000000000bb', note_type: params[4],
          content: JSON.parse(params[5] as string) as unknown, modality: params[8],
        }] });
      }
      if (sql.includes('INSERT INTO note_versions')) sources.push(params[3]);
      return Promise.resolve({ rows: [] as unknown[] });
    });

    await seedRecruiterCases(
      { query } as unknown as pg.PoolClient,
      { id: 'recruiter-1', organizationId: null } as User,
    );

    // Hand-written, so nothing may present them as a model's text.
    expect(sources).toEqual(['manual', 'manual']);
    expect(inserted.map((params) => params.slice(12))).toEqual([[null, null, null, null], [null, null, null, null]]);

    const saved = inserted.map((params) => saveNoteSchema.omit({ draft: true, attempt: true }).parse({
      patientId: params[2], templateId: params[3], noteType: params[4],
      content: JSON.parse(params[5] as string) as unknown, quickNotes: params[6],
      patientContextSnapshot: params[7], modality: params[8],
      durationMinutes: params[9], generationTimeMs: params[10], visitDate: params[11],
    }));
    expect(saved.map(({ noteType, visitDate }) => [noteType, visitDate])).toEqual([
      ['initial_eval', '2026-11-30'],
      ['progress_note', '2026-12-28'],
    ]);
    expect(saved.map((note) => note.quickNotes)).toEqual(DEMO_VISITS.map((visit) => visit.quickNotes));
  });
});
