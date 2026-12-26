import { describe, it, expect } from 'vitest';
import { countBillingUnits } from './billing-units';

const charge = (cptCode: string, minutes: number, units = 1) => ({
  cptCode,
  description: `Service ${cptCode}`,
  minutes,
  units,
});

// Every charge below is recorded in the notes unless a test says otherwise.
const notesFor = (charges: ReturnType<typeof charge>[]) => charges.map((c) => `${c.minutes} min`).join(', ');

const unitsByCode = (charges: ReturnType<typeof charge>[]) =>
  Object.fromEntries((countBillingUnits({ charges }, notesFor(charges)).billing?.charges ?? []).map((c) => [c.cptCode, c.units]));

describe('countBillingUnits', () => {
  // Examples 1, 3, 4 and 5 in CMS Claims Processing Manual ch. 5 §20.2.C.
  it.each([
    ['1', [charge('97112', 24), charge('97110', 23)], { '97112': 2, '97110': 1 }],
    ['3', [charge('97110', 33), charge('97140', 7)], { '97110': 2, '97140': 1 }],
    [
      '4',
      [charge('97110', 18), charge('97140', 13), charge('97116', 10), charge('97035', 8)],
      { '97110': 1, '97140': 1, '97116': 1 },
    ],
    ['5', [charge('97112', 7), charge('97110', 7)], { '97112': 1 }],
  ])('matches CMS example %s', (_example, charges, expected) => {
    expect(unitsByCode(charges)).toEqual(expected);
  });

  it('says which timed service has no unit and still counts its minutes', () => {
    const { billing, alerts } = countBillingUnits({
      charges: [charge('97110', 18), charge('97140', 13), charge('97116', 10), charge('97035', 8)],
      totalTimedMinutes: 49,
      totalUnits: 4,
    }, 'TE 18, MT 13, gait 10, US 8');
    expect(billing).toMatchObject({ totalTimedMinutes: 49, totalUnits: 3 });
    expect(alerts).toEqual([
      'Service 97035 (8 min) has no billable unit: 49 total timed minutes support 3 units.',
    ]);
  });

  it('bills nothing under 8 minutes', () => {
    const { billing, alerts } = countBillingUnits({ charges: [charge('97110', 7)] }, 'TE 7');
    expect(billing).toEqual({ totalTimedMinutes: 7, totalUnits: 0 });
    expect(alerts).toHaveLength(1);
  });

  it('adds the minutes of two charges for the same code', () => {
    expect(unitsByCode([charge('97140', 10), charge('97140', 5)])).toEqual({ '97140': 1 });
  });

  it('drops codes outside the listed timed codes', () => {
    expect(countBillingUnits({
      charges: [charge('97010', 10), charge('97015', 10)],
      suggestedCodes: [{ cptCode: '97014', description: 'E-stim' }],
    }, 'hot pack 10, bike 10')).toEqual({ billing: undefined, alerts: [] });
  });

  it('accepts the sum of two recorded times', () => {
    const { billing } = countBillingUnits({ charges: [charge('97140', 15)] }, 'STM 10 min, jt mobs 5 min');
    expect(billing).toMatchObject({ totalTimedMinutes: 15, totalUnits: 1 });
  });

  it('accepts a sum that uses the same recorded time more than once', () => {
    const { billing } = countBillingUnits(
      { charges: [charge('97110', 30), charge('97140', 25)] },
      'squats 10 min, bridges 10 min, step ups 10 min, STM 5 min',
    );
    expect(billing).toMatchObject({ totalTimedMinutes: 55, totalUnits: 4 });
  });

  it('accepts a sum of up to 8 hours and no more', () => {
    const { billing, alerts } = countBillingUnits(
      { charges: [charge('97110', 480), charge('97140', 481)] },
      'TE 240 min, MT 239 min, gait 1 min, US 1 min',
    );
    expect(billing?.charges).toMatchObject([{ cptCode: '97110', minutes: 480 }]);
    expect(alerts).toHaveLength(1);
  });

  it('still accepts more than 8 hours when the number itself is in the notes', () => {
    const { billing, alerts } = countBillingUnits({ charges: [charge('97110', 600)] }, 'TE 600 min');
    expect(billing).toMatchObject({ totalTimedMinutes: 600, totalUnits: 40 });
    expect(alerts).toEqual([]);
  });

  // The check is synchronous, so slow input stalls every request on the instance.
  // The limit sits far from both sides: milliseconds bounded, tens of seconds not.
  it.each([
    [
      'the most distinct times',
      Array.from({ length: 833 }, (_, i) => `${i + 167}min`).join(''),
      [charge('97110', 100), charge('97140', 1_000_000), charge('97530', Number.MAX_SAFE_INTEGER)],
    ],
    [
      'the most times, and thousands of charges',
      '1min'.repeat(1250),
      Array.from({ length: 3000 }, (_, i) => charge('97110', 2000 + i)),
    ],
  ])('stays fast on 5,000 characters holding %s', (_case, notes, charges) => {
    expect(notes.length).toBeGreaterThan(4990);
    expect(notes.length).toBeLessThanOrEqual(5000);

    const start = performance.now();
    const { billing, alerts } = countBillingUnits({ charges }, notes);
    const elapsedMs = performance.now() - start;

    expect(billing?.charges).toBeUndefined();
    expect(alerts).toHaveLength(charges.length);
    expect(elapsedMs).toBeLessThan(2000);
  }, 180_000);

  it('does not bill minutes the therapist did not record', () => {
    const { billing, alerts } = countBillingUnits(
      { charges: [charge('97110', 12), charge('97140', 15)] },
      'DF 12. TE 12, NMR 14, MT 5 talar glides',
    );
    expect(billing?.charges).toEqual([charge('97110', 12)]);
    expect(billing?.suggestedCodes).toEqual([{ cptCode: '97140', description: 'Service 97140' }]);
    expect(alerts).toEqual([
      'Minutes for Service 97140 could not be matched to your notes. Add them if you want to bill for it.',
    ]);
  });

  it('keeps suggested codes and modifiers', () => {
    const billing = {
      suggestedCodes: [{ cptCode: '97110', description: 'Therapeutic Exercise' }],
      suggestedModifiers: ['GP'],
    };
    expect(countBillingUnits(billing, 'ther ex').billing).toEqual(billing);
  });

  it('passes through a note without billing', () => {
    expect(countBillingUnits(undefined, '')).toEqual({ billing: undefined, alerts: [] });
  });
});
