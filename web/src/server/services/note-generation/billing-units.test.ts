import { describe, it, expect } from 'vitest';
import { countBillingUnits } from './billing-units';

const charge = (cptCode: string, minutes: number, units = 1) => ({
  cptCode,
  description: `Service ${cptCode}`,
  minutes,
  units,
});

const unitsByCode = (charges: ReturnType<typeof charge>[]) =>
  Object.fromEntries((countBillingUnits({ charges }).billing?.charges ?? []).map((c) => [c.cptCode, c.units]));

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
    });
    expect(billing).toMatchObject({ totalTimedMinutes: 49, totalUnits: 3 });
    expect(alerts).toEqual([
      'Service 97035 (8 min) has no billable unit: 49 total timed minutes support 3 units.',
    ]);
  });

  it('bills nothing under 8 minutes', () => {
    const { billing, alerts } = countBillingUnits({ charges: [charge('97110', 7)] });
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
    })).toEqual({ billing: undefined, alerts: [] });
  });

  it('keeps suggested codes and modifiers', () => {
    const billing = {
      suggestedCodes: [{ cptCode: '97110', description: 'Therapeutic Exercise' }],
      suggestedModifiers: ['GP'],
    };
    expect(countBillingUnits(billing).billing).toEqual(billing);
  });

  it('passes through a note without billing', () => {
    expect(countBillingUnits(undefined)).toEqual({ billing: undefined, alerts: [] });
  });
});
