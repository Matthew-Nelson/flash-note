import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import { PagerFocusProvider, PagerNav } from './ListPager';

/** The lists remount on every page, so each `page` gets a new pager. */
function List({ page, links = ['prev', 'next'], visible = true }: {
  page: number;
  links?: ('prev' | 'next')[];
  visible?: boolean;
}): React.ReactElement {
  return (
    <PagerFocusProvider>
      <main id="main-content" tabIndex={-1}>
        <PagerNav key={page} label="Notes pagination" visible={visible}>
          {links.map((rel) => (
            // jsdom can't navigate
            <a key={rel} href="/list" rel={rel} onClick={(e) => e.preventDefault()}>
              {rel}
            </a>
          ))}
        </PagerNav>
      </main>
    </PagerFocusProvider>
  );
}

const link = (name: string): HTMLElement => screen.getByRole('link', { name });

describe('PagerNav', () => {
  it('leaves focus alone until a pager link is used', () => {
    render(<List page={1} />);
    expect(document.body).toHaveFocus();
  });

  it('focuses the same direction on the next page', () => {
    const { rerender } = render(<List page={1} />);
    fireEvent.click(link('next'));
    rerender(<List page={2} />);
    expect(link('next')).toHaveFocus();
  });

  it('focuses the pager when that direction is gone', () => {
    const { rerender } = render(<List page={1} />);
    fireEvent.click(link('next'));
    rerender(<List page={2} links={['prev']} />);
    expect(screen.getByRole('navigation')).toHaveFocus();
  });

  it('focuses the page content when there is no pager left', () => {
    const { rerender } = render(<List page={1} />);
    fireEvent.click(link('next'));
    rerender(<List page={2} visible={false} />);
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it.each(['metaKey', 'ctrlKey', 'shiftKey', 'altKey'])(
    'ignores a click with %s, which leaves this page as it is',
    (modifier) => {
      const { rerender } = render(<List page={1} />);
      fireEvent.click(link('next'), { [modifier]: true });
      rerender(<List page={2} />);
      expect(document.body).toHaveFocus();
    },
  );
});
