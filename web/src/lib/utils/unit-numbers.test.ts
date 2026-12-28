import { describe, expect, it } from 'vitest';
import type { HallucinationKind } from '@/lib/types';
import { findUnitNumbers } from './unit-numbers';

const values = (content: string, kind: HallucinationKind) =>
  findUnitNumbers(content, kind).map((n) => n.value);

describe('findUnitNumbers', () => {
  it.each<[HallucinationKind, string, string[]]>([
    ['rom_degrees', '115', ['115°', '115 °', '115 degrees', '115 degree', '115 deg', '115-degree', '115 Degrees']],
    ['rom_degrees', '12.5', ['12.5°', '12.5 degrees']],
    ['billing_minutes', '15', ['15 min', '15 mins', '15min', '15 minutes', '15-minute']],
    ['goal_percent', '75', ['75%', '75 %']],
    ['mmt_grade', '4', ['4/5', '4 / 5', '4 /5']],
    ['mmt_grade', '4+', ['4+/5', '4+ / 5']],
    ['mmt_grade', '4-', ['4-/5', '4- / 5']],
  ])('reads every spelling of %s %s as the same value', (kind, value, spellings) => {
    for (const text of spellings) {
      expect(findUnitNumbers(`Recorded ${text} today.`, kind)).toEqual([{ value, text }]);
    }
  });

  it.each<[HallucinationKind, string, string[]]>([
    ['rom_degrees', 'Flexion 115°.', ['115']],
    ['rom_degrees', 'Flexion 12.5°.', ['12.5']],
    ['billing_minutes', 'Walked 12.5 min.', ['12.5']],
    ['goal_percent', 'Loaded at 12.5%.', ['12.5']],
    ['mmt_grade', 'Quadriceps 4+/5, hamstrings 3.5/5.', ['4+', '3.5']],
    ['mmt_grade', 'Seen 3/5/2026, pain 4/10.', []],
  ])('reads whole %s numbers in "%s"', (kind, content, expected) => {
    expect(values(content, kind)).toEqual(expected);
  });

  it('keeps the categories apart', () => {
    const content = 'Flexion 115°, rode 20 min, 80% of goal, quadriceps 4/5.';
    expect(values(content, 'rom_degrees')).toEqual(['115']);
    expect(values(content, 'billing_minutes')).toEqual(['20']);
    expect(values(content, 'goal_percent')).toEqual(['80']);
    expect(values(content, 'mmt_grade')).toEqual(['4']);
  });

  it('gives the same answer on every call', () => {
    const content = 'Flexion 115°, extension 5 degrees.';
    const first = findUnitNumbers(content, 'rom_degrees');
    expect(first).toHaveLength(2);
    expect(findUnitNumbers(content, 'rom_degrees')).toEqual(first);
    expect(values('5°', 'rom_degrees')).toEqual(['5']);
  });

  // Rescanning the run from each of its digits takes far longer than this limit.
  it('stays fast on a long run of digits', () => {
    const content = `${'1'.repeat(100_000)} 1.${'1'.repeat(100_000)}${' '.repeat(100_000)}`;
    const start = performance.now();
    for (const kind of ['rom_degrees', 'mmt_grade', 'billing_minutes', 'goal_percent'] as const) {
      expect(findUnitNumbers(content, kind)).toEqual([]);
    }
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
