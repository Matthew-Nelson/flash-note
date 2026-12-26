import { describe, it, expect } from 'vitest';
import type { HallucinationIssue } from '@/lib/types';
import { detectHallucinations, extractAllNumbers } from './hallucination-detector';

function titles(issues: HallucinationIssue[]): string[] {
  return issues.map((i) => `${i.kind}:${i.value}@${i.sectionTitle}`);
}

describe('extractAllNumbers', () => {
  it('captures plain integers and decimals', () => {
    const s = extractAllNumbers('ROM 110°, 23.5 min, 4 reps');
    expect(s.has('110')).toBe(true);
    expect(s.has('23.5')).toBe(true);
    expect(s.has('4')).toBe(true);
  });

  it('captures MMT grade tokens both with and without sign', () => {
    const s = extractAllNumbers('quad strength 4+/5');
    expect(s.has('4+')).toBe(true);
    expect(s.has('4')).toBe(true);
    expect(s.has('5')).toBe(true);
  });

  it('returns empty set for empty input', () => {
    const s = extractAllNumbers('');
    expect(s.size).toBe(0);
  });
});

describe('detectHallucinations — ROM degrees', () => {
  it('does NOT flag ROM degrees that appear in the input', () => {
    const issues = detectHallucinations(
      'knee flex 110°, ext 0°',
      [{ title: 'Objective', content: 'Knee flexion measured at 110°, extension at 0°.' }],
    );
    expect(issues).toEqual([]);
  });

  it('flags ROM degrees that are NOT in the input', () => {
    const issues = detectHallucinations(
      'knee flex 110°',
      [{ title: 'Objective', content: 'Knee flexion increased from 95° to 120°.' }],
    );
    expect(issues).toHaveLength(2);
    expect(titles(issues)).toEqual(
      expect.arrayContaining(['rom_degrees:95@Objective', 'rom_degrees:120@Objective']),
    );
  });

  it('recognizes "degrees" and "deg" spellings', () => {
    const issues = detectHallucinations(
      'some notes',
      [{ title: 'Objective', content: 'ROM 45 degrees and elbow 30 deg.' }],
    );
    expect(titles(issues)).toEqual([
      'rom_degrees:45@Objective',
      'rom_degrees:30@Objective',
    ]);
  });
});

describe('detectHallucinations — MMT grades', () => {
  it('does NOT flag MMT grades present in input', () => {
    const issues = detectHallucinations(
      'quad 4/5',
      [{ title: 'Objective', content: 'Quadriceps 4/5 strength grade.' }],
    );
    expect(issues).toEqual([]);
  });

  it('flags MMT grades NOT in input', () => {
    const issues = detectHallucinations(
      'quad strong',
      [{ title: 'Objective', content: 'Hip abductors 3/5 and quadriceps 4/5.' }],
    );
    const mmtIssues = issues.filter((i) => i.kind === 'mmt_grade');
    expect(mmtIssues).toHaveLength(2);
    expect(mmtIssues.map((i) => i.value).sort()).toEqual(['3', '4']);
  });

  it('handles grade-with-sign like "3+/5"', () => {
    const issues = detectHallucinations(
      'strength improving',
      [{ title: 'Objective', content: 'Hip flex 3+/5.' }],
    );
    const mmt = issues.find((i) => i.kind === 'mmt_grade');
    expect(mmt?.value).toBe('3+');
  });
});

describe('detectHallucinations — billing minutes', () => {
  it('does NOT flag billing minutes present in input', () => {
    const issues = detectHallucinations(
      'tx 30 min',
      [{ title: 'Objective', content: 'Therapeutic exercise 30 min.' }],
    );
    expect(issues.filter((i) => i.kind === 'billing_minutes')).toEqual([]);
  });

  it('flags billing minutes NOT in input', () => {
    const issues = detectHallucinations(
      'tx applied',
      [{ title: 'Objective', content: 'Manual therapy 15 min, ther ex 25 minutes.' }],
    );
    const bill = issues.filter((i) => i.kind === 'billing_minutes');
    expect(bill.map((i) => i.value).sort()).toEqual(['15', '25']);
  });
});

describe('detectHallucinations — goal percentages', () => {
  it('does NOT flag percentages present in input', () => {
    const issues = detectHallucinations(
      '75% toward goal',
      [{ title: 'Assessment', content: 'Patient 75% toward flexion goal.' }],
    );
    expect(issues.filter((i) => i.kind === 'goal_percent')).toEqual([]);
  });

  it('flags percentages NOT in input', () => {
    const issues = detectHallucinations(
      'progressing well',
      [{ title: 'Assessment', content: 'Patient 90% toward goal.' }],
    );
    const pct = issues.filter((i) => i.kind === 'goal_percent');
    expect(pct).toHaveLength(1);
    expect(pct[0].value).toBe('90');
  });
});

// Each of these is supported by the shorthand, and was flagged only because the
// number was split or misread.
describe('detectHallucinations — number parsing', () => {
  it.each([
    ['a decimal angle', 'knee flex 12.5°', 'Knee flexion 12.5°.'],
    ['a decimal percentage', '12.5% body weight', 'Loaded at 12.5% of body weight.'],
    ['decimal minutes', 'walked 7.5 min', 'Walked for 7.5 min.'],
    ['a decimal rating out of 5', 'balance rated 3.5', 'Balance rated 3.5/5.'],
    ['a signed grade written without "/5"', 'R quad 4+, HS 4- B', 'R quadriceps 4+/5, hamstrings 4-/5 bilaterally.'],
    ['a range of signed grades', 'hip abd 3+ to 4-/5', 'Hip abduction 3+/5 to 4-/5.'],
    ['a date', 'DOI march 5 2026', 'Date of injury 3/5/2026.'],
  ])('accepts %s', (_name, input, content) => {
    expect(detectHallucinations(input, [{ title: 'Objective', content }])).toEqual([]);
  });

  it.each([
    ['a decimal angle', 'knee flex 12°', 'Knee flexion 12.5°.', '12.5', '12.5°'],
    ['a signed grade when only the plain grade was entered', 'quad 4', 'Quadriceps 4+/5.', '4+', '4+/5'],
    ['a sign read from a spinal level', 'mobs L4-5', 'Quadriceps 4-/5.', '4-', '4-/5'],
    ['a sign read from a hyphenated word', '4-way hip', 'Quadriceps 4-/5.', '4-', '4-/5'],
  ])('still flags %s', (_name, input, content, value, text) => {
    expect(detectHallucinations(input, [{ title: 'Objective', content }])).toEqual([
      expect.objectContaining({ value, text }),
    ]);
  });
});

describe('detectHallucinations — flagged text', () => {
  it('reports each number as the note writes it, without the surrounding sentence', () => {
    const issues = detectHallucinations('no numbers here', [
      { title: 'Objective', content: 'Flexion 120 degrees, quad 4+/5, manual 15 min, 80% of goal.' },
    ]);
    expect(issues.map((i) => i.text)).toEqual(['120 degrees', '4+/5', '15 min', '80%']);
  });
});

describe('detectHallucinations — edge cases', () => {
  it('returns empty when input and output are both empty', () => {
    expect(detectHallucinations('', [])).toEqual([]);
  });

  it('returns empty when sections have no numeric content', () => {
    expect(
      detectHallucinations('notes', [
        { title: 'Subjective', content: 'Patient reports generalized soreness.' },
      ]),
    ).toEqual([]);
  });

  it('scans every section independently', () => {
    const issues = detectHallucinations(
      '',
      [
        { title: 'Subjective', content: 'Patient reports soreness 4/5 tender.' },
        { title: 'Objective', content: 'Hip strength 3/5.' },
      ],
    );
    // One MMT issue per section.
    const mmt = issues.filter((i) => i.kind === 'mmt_grade');
    expect(mmt).toHaveLength(2);
    expect(new Set(mmt.map((i) => i.sectionTitle))).toEqual(
      new Set(['Subjective', 'Objective']),
    );
  });

  it.each(['12 mins', '12-minute', '12 min', '45 degree', '45-degree'])('checks a number written as "%s"', (text) => {
    const sections = [{ title: 'Objective', content: `Recorded ${text} today.` }];
    expect(detectHallucinations('gait training', sections)).toMatchObject([{ text }]);
    expect(detectHallucinations('gait 12, flexion 45', sections)).toEqual([]);
  });
});
