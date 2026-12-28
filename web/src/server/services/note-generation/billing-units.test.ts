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

  it('accepts a sum of equal recorded times', () => {
    const { billing, alerts } = countBillingUnits(
      { charges: [charge('97110', 20), charge('97140', 15)] },
      'squats 10 min, bridges 10 min, step ups 10 min, STM 5 min',
    );
    expect(billing).toMatchObject({ totalTimedMinutes: 35, totalUnits: 2 });
    expect(alerts).toEqual([]);
  });

  it('does not bill one recorded time twice for the same code', () => {
    const { billing, alerts } = countBillingUnits({ charges: [charge('97110', 15), charge('97110', 15)] }, 'TE 15 min');
    expect(billing).toEqual({ charges: [charge('97110', 15)], totalTimedMinutes: 15, totalUnits: 1 });
    expect(alerts).toEqual([
      'Minutes for Service 97110 could not be matched to your notes. Add them if you want to bill for it.',
    ]);
  });

  it.each(['TE 15 min', 'TE 15'])('gives the one time in "%s" to the first charge and suggests the other code once', (notes) => {
    const { billing, alerts } = countBillingUnits(
      { charges: [charge('97140', 15), charge('97110', 15), charge('97110', 15)] },
      notes,
    );
    expect(billing).toEqual({
      charges: [charge('97140', 15)],
      totalTimedMinutes: 15,
      totalUnits: 1,
      suggestedCodes: [{ cptCode: '97110', description: 'Service 97110' }],
    });
    expect(alerts).toHaveLength(2);
  });

  it('does not suggest a code that a later charge bills', () => {
    const { billing, alerts } = countBillingUnits({ charges: [charge('97110', 20), charge('97110', 15)] }, 'TE 15 min');
    expect(billing).toEqual({ charges: [charge('97110', 15)], totalTimedMinutes: 15, totalUnits: 1 });
    expect(alerts).toHaveLength(1);
  });

  it('does not reuse a time that is part of a sum', () => {
    const { billing, alerts } = countBillingUnits(
      { charges: [charge('97110', 30), charge('97140', 25)] },
      'squats 10 min, bridges 10 min, step ups 10 min, STM 5 min',
    );
    expect(billing?.charges).toEqual([charge('97110', 30, 2)]);
    expect(alerts).toHaveLength(1);
  });

  it.each([
    ['TE 15 min: squats 3x15', 2, 15],
    ['squats 3x15, TE 15 min', 2, 15],
    ['TE 15.0 min: squats 3x15', 2, 15],
    ['TE 15-min: squats 3x15', 2, 15],
    ['TE 15 min, MT 15-min', 2, 30],
    ['TE 15 min, NMR 15', 2, 15],
    ['TE 15 min, MT 15 min, 3x15', 3, 30],
    ['TE 15, NMR 15', 2, 30],
  ])('ignores bare copies of a number written with "min": %s', (notes, count, billed) => {
    const { billing, alerts } = countBillingUnits(
      { charges: Array.from({ length: count }, () => charge('97110', 15)) },
      notes,
    );
    expect(billing?.totalTimedMinutes).toBe(billed);
    expect(alerts).toHaveLength(count - billed / 15);
  });

  it.each([
    ['STM 12.4 min, jt mobs 2.6 min', 15],
    ['STM 7.35 min, jt mobs 7.65 min', 15],
    ['STM 12.4 min, jt mobs 2.5 min', undefined],
  ])('adds decimal times exactly: %s', (notes, billed) => {
    const { billing } = countBillingUnits({ charges: [charge('97140', 15)] }, notes);
    expect(billing?.totalTimedMinutes).toBe(billed);
  });

  it('does not add up numbers written without "min"', () => {
    const { billing, alerts } = countBillingUnits({ charges: [charge('97110', 15)] }, 'squats 3x10, SLR 5');
    expect(billing?.charges).toBeUndefined();
    expect(alerts).toHaveLength(1);
  });

  it('gives a time to the charge for exactly that time before a sum can use it', () => {
    const { billing } = countBillingUnits(
      { charges: [charge('97140', 15), charge('97110', 10)] },
      'STM 10 min, jt mobs 5 min',
    );
    expect(billing?.charges).toEqual([charge('97110', 10)]);
  });

  it.each([
    ['same code', '97110', '97110', 'squats 15 min, bridges 15 min'],
    ['different codes', '97110', '97140', 'TE 15, MT 15'],
    ['a total beside its parts', '97110', '97140', '30 min total: TE 15 min, MT 15 min'],
    ['one time and one sum', '97110', '97140', 'TE 15 min, STM 10 min, jt mobs 5 min'],
    ['one time and one sum, codes swapped', '97140', '97110', 'TE 15 min, STM 10 min, jt mobs 5 min'],
    ['a sum that must leave the time without "min"', '97110', '97140', 'STM 10 min, TE 15, jt mobs 5 min'],
  ])('counts two services of 15 min: %s', (_case, first, second, notes) => {
    const { billing, alerts } = countBillingUnits({ charges: [charge(first, 15), charge(second, 15)] }, notes);
    expect(billing).toMatchObject({ totalTimedMinutes: 30, totalUnits: 2 });
    expect(alerts).toEqual([]);
  });

  // 20 could also be 14 + 6, which would leave nothing that adds up to 19.
  it.each([[[20, 19]], [[19, 20]]])('finds the split that supports every charge: %j', (minutes) => {
    const { billing, alerts } = countBillingUnits(
      { charges: minutes.map((m) => charge('97110', m)) },
      'squats 12 min, bridges 8 min, step ups 14 min, balance 6 min, gait 5 min',
    );
    expect(billing).toMatchObject({ totalTimedMinutes: 39 });
    expect(alerts).toEqual([]);
  });

  it('finds the split for a long visit whose charges use every recorded time', () => {
    const { billing, alerts } = countBillingUnits(
      { charges: [charge('97110', 41), charge('97112', 37), charge('97140', 33), charge('97530', 27)] },
      [3, 4, 5, 6, 8, 9, 11, 12, 14, 17, 21, 28].map((m) => `${m} min`).join(', '),
    );
    expect(billing).toMatchObject({ totalTimedMinutes: 138 });
    expect(alerts).toEqual([]);
  });

  it.each([0, -15, 7.5, 1e308])('does not bill %d minutes from the model', (minutes) => {
    const { billing, alerts } = countBillingUnits({ charges: [charge('97110', minutes)] }, 'pain 0/10. STM 10 min, TE 5 min');
    expect(billing).toEqual({ suggestedCodes: [{ cptCode: '97110', description: 'Service 97110' }] });
    expect(alerts).toHaveLength(1);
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

  it.each([
    [
      'equal times, each with its own charge',
      '1min'.repeat(1250),
      Array.from({ length: 1250 }, () => charge('97110', 1)),
      1250,
    ],
    [
      'equal times, and thousands of charges for sums of them',
      '1min'.repeat(1250),
      Array.from({ length: 3000 }, () => charge('97110', 2)),
      1250,
    ],
    [
      'distinct times, and thousands of charges for sums of them',
      Array.from({ length: 833 }, (_, i) => `${i + 167}min`).join(''),
      Array.from({ length: 3000 }, (_, i) => charge('97110', 335 + (i % 146))),
      Array.from({ length: 833 }, (_, i) => i + 167).reduce((sum, m) => sum + m),
    ],
    [
      'small distinct times that make each sum in countless ways',
      Array.from({ length: 900 }, (_, i) => `${(i % 90) + 10}min`).join('').slice(0, 5000),
      Array.from({ length: 3000 }, (_, i) => charge('97110', 480 - (i % 300))),
      Array.from({ length: 900 }, (_, i) => (i % 90) + 10).reduce((sum, m) => sum + m),
    ],
  ])('stays fast and never bills more than was recorded on %s', (_case, notes, charges, recordedMinutes) => {
    expect(notes.length).toBeGreaterThan(4400);
    expect(notes.length).toBeLessThanOrEqual(5000);

    const start = performance.now();
    const { billing } = countBillingUnits({ charges }, notes);
    const elapsedMs = performance.now() - start;

    expect(billing?.totalTimedMinutes ?? 0).toBeLessThanOrEqual(recordedMinutes);
    expect(elapsedMs).toBeLessThan(2000);
  }, 180_000);

  it.each([[1250, 1], [625, 2]])('bills all %d charges of %d min when the notes record that much', (count, minutes) => {
    const { billing, alerts } = countBillingUnits(
      { charges: Array.from({ length: count }, () => charge('97110', minutes)) },
      '1min'.repeat(1250),
    );
    expect(billing).toMatchObject({ totalTimedMinutes: 1250 });
    expect(alerts).toEqual([]);
  });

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
