import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { HallucinationIssue } from '@/lib/types';
import { HallucinationFlag } from './HallucinationFlag';

function issue(partial: Partial<HallucinationIssue> = {}): HallucinationIssue {
  return { kind: 'rom_degrees', value: '120', text: '120°', sectionTitle: 'Objective', ...partial };
}

function renderFlag(issues: HallucinationIssue[]) {
  return render(<HallucinationFlag issues={issues} headingId="check" />);
}

describe('HallucinationFlag', () => {
  it('shows nothing without issues but keeps the live region mounted (Rule 13)', () => {
    const { container } = renderFlag([]);
    expect(container).toHaveTextContent('');
    expect(container.querySelector('[aria-live="polite"]')).toBeInTheDocument();
  });

  it('lists the numbers as written, grouped by section', () => {
    renderFlag([
      issue(),
      issue({ kind: 'mmt_grade', value: '4+', text: '4+/5' }),
      issue({ kind: 'goal_percent', value: '90', text: '90%', sectionTitle: 'Assessment' }),
    ]);

    const panel = screen.getByRole('group', { name: 'Check 3 numbers before saving' });
    expect(panel).toHaveTextContent(
      'These are in the draft, but we didn’t find them in your session notes or patient context.',
    );
    expect(within(panel).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Objective: 120°, 4+/5',
      'Assessment: 90%',
    ]);
  });

  it('lists a number repeated in one section once', () => {
    renderFlag([issue(), issue()]);
    const panel = screen.getByRole('group', { name: 'Check 1 number before saving' });
    expect(panel).toHaveTextContent('This is in the draft, but we didn’t find it');
    expect(within(panel).getByRole('listitem')).toHaveTextContent(/^Objective: 120°$/);
  });

  it('says what the check leaves out, and never says "hallucination"', () => {
    const { container } = renderFlag([issue()]);
    expect(container).toHaveTextContent('Only degrees, strength grades, minutes, and percentages are checked.');
    expect(container).not.toHaveTextContent(/hallucinat/i);
  });

  it('is announced politely, not as an assertive alert', () => {
    renderFlag([issue()]);
    expect(screen.getByRole('group').closest('[aria-live]')).toHaveAttribute('aria-live', 'polite');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
