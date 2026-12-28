'use client';

import { usePathname } from 'next/navigation';
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react';

const UsedLinkContext = createContext<RefObject<string | null>>({ current: null });

/**
 * Remembers which pager link was used. It has to outlive the list page: a
 * redirect from a page past the end unmounts the whole page.
 */
export function PagerFocusProvider({ children }: { children: ReactNode }): React.ReactElement {
  const usedLinkRef = useRef<string | null>(null);
  const pathname = usePathname();
  // A layout effect, so it runs before a pager on the new page looks.
  useLayoutEffect(() => {
    usedLinkRef.current = null;
  }, [pathname]);
  return <UsedLinkContext.Provider value={usedLinkRef}>{children}</UsedLinkContext.Provider>;
}

/**
 * Pager of a server-rendered list. Paging replaces the whole list, the used link
 * with it, which would drop keyboard focus to <body>. The new pager takes it:
 * on the link with the same `rel`, else on itself.
 *
 * Render it even for a single page: paging can leave no pager to focus.
 */
export function PagerNav({ label, visible, className, children }: {
  label: string;
  visible: boolean;
  className?: string;
  children: ReactNode;
}): React.ReactElement | null {
  const usedLinkRef = useContext(UsedLinkContext);
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const rel = usedLinkRef.current;
    if (!rel) return;
    usedLinkRef.current = null;
    const nav = navRef.current;
    let target = nav?.querySelector<HTMLElement>(`a[rel="${rel}"]`);
    if (!target && nav) {
      // Focusable only when it has to be, so the pager adds no click target.
      nav.tabIndex = -1;
      target = nav;
    }
    // The navigation has already placed the scroll.
    (target ?? document.getElementById('main-content'))?.focus({ preventScroll: true });
  }, [usedLinkRef]);

  // Listened for on the element: keyboard use arrives as the link's own click.
  useEffect(() => {
    function onClick(e: MouseEvent): void {
      // A modified click opens another tab or window and leaves this page as it is.
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = (e.target as Element).closest('a[rel]');
      if (link) usedLinkRef.current = link.getAttribute('rel');
    }
    const nav = navRef.current;
    nav?.addEventListener('click', onClick);
    return (): void => nav?.removeEventListener('click', onClick);
  }, [usedLinkRef, visible]);

  if (!visible) return null;

  return (
    <nav ref={navRef} aria-label={label} className={className}>
      {children}
    </nav>
  );
}
