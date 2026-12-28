import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DeleteAccountSection } from './DeleteAccountSection';

describe('DeleteAccountSection', () => {
  it('says how to ask for deletion without promising that everything is deleted', () => {
    const { container } = render(<DeleteAccountSection />);

    expect(container.textContent).toBe(
      'To ask us to delete your account, email support@flashnote.co. Some records, such as note history and activity logs, may be kept.'
    );
  });

  it('links the support address as an email link', () => {
    render(<DeleteAccountSection />);

    expect(screen.getByRole('link', { name: 'support@flashnote.co' })).toHaveAttribute(
      'href',
      'mailto:support@flashnote.co'
    );
  });

  it('offers no button, because the app cannot delete an account', () => {
    render(<DeleteAccountSection />);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
