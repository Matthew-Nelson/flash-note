import { render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { LocalDate } from './LocalDate';

describe('LocalDate', () => {
  const date = new Date(2026, 3, 18, 12);

  it('shows the day in the browser', () => {
    render(<LocalDate date={date} />);
    expect(screen.getByText('Apr 18, 2026')).toHaveAttribute('datetime', date.toISOString());
  });

  it('leaves the day out of the server HTML, where the time zone is not known', () => {
    expect(renderToString(<LocalDate date={date} />)).not.toContain('2026</time>');
  });
});
