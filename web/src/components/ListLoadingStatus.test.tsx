import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';

import { AnnounceLoading, ListLoadingStatus } from './ListLoadingStatus';

describe('ListLoadingStatus', () => {
  it('writes into the region it already had, and clears it when loading ends', () => {
    const { rerender } = render(<ListLoadingStatus>rows</ListLoadingStatus>);
    const region = screen.getByRole('status');
    expect(region).toBeEmptyDOMElement();

    rerender(
      <ListLoadingStatus>
        <AnnounceLoading message="Loading notes" />
      </ListLoadingStatus>,
    );
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent('Loading notes');

    rerender(<ListLoadingStatus>rows</ListLoadingStatus>);
    expect(region).toBeEmptyDOMElement();
  });
});
