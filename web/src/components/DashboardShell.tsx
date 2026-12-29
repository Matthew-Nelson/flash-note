'use client';

import { DraftContext } from '@/hooks/use-draft-guard';
import { followSignOutElsewhere } from '@/lib/sign-out';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Sidebar } from './Sidebar';

// Tailwind's `lg`, where the drawer gives way to the static sidebar
const DESKTOP_QUERY = '(min-width: 1024px)';

/** Where focus goes once the drawer has closed. A null path means the current page. */
type FocusTarget = 'opener' | { mainOf: string | null };

const SidebarContext = createContext<{ openSidebar: (opener: HTMLElement) => void }>({
  openSidebar: () => {},
});

export function useSidebar() {
  return useContext(SidebarContext);
}

interface DashboardShellProps {
  user: { email: string };
  children: React.ReactNode;
}

export function DashboardShell({ user, children }: DashboardShellProps) {
  const [drafts] = useState(() => new Set<symbol>());
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [signedOutElsewhere, setSignedOutElsewhere] = useState(false);
  const pathname = usePathname();
  const contentRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const focusTarget = useRef<FocusTarget | null>(null);

  function openSidebar(opener: HTMLElement) {
    openerRef.current = opener;
    focusTarget.current = null;
    setSidebarOpen(true);
  }

  function closeSidebar(target: FocusTarget) {
    focusTarget.current = target;
    setSidebarOpen(false);
  }

  // Rule 4: the session is gone for every window, so none may keep showing patient data
  useEffect(() => followSignOutElsewhere(() => {
    // Flushed, or an unsaved draft would raise the browser's "Leave site?" prompt
    // with the patient data still behind it. The event clears what was typed; the
    // state removes the rest, such as names and saved notes the server sent.
    flushSync(() => {
      window.dispatchEvent(new CustomEvent('flashnote:logout'));
      setSignedOutElsewhere(true);
    });
  }), []);

  useEffect(() => {
    if (!sidebarOpen) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const desktop = window.matchMedia(DESKTOP_QUERY);
    function closeOnDesktop() {
      // The menu button is hidden at this width, so focus cannot go back to it
      if (desktop.matches) closeSidebar({ mainOf: null });
    }
    desktop.addEventListener('change', closeOnDesktop);
    return () => {
      desktop.removeEventListener('change', closeOnDesktop);
      document.body.style.overflow = overflow;
    };
  }, [sidebarOpen]);

  // Runs after the commit that lifts `inert`, so the target can take focus
  useEffect(() => {
    const target = focusTarget.current;
    const column = contentRef.current;
    if (sidebarOpen || !target || !column) return;
    if (target === 'opener' && openerRef.current?.isConnected) {
      focusTarget.current = null;
      openerRef.current.focus();
      return;
    }
    if (target !== 'opener' && target.mainOf && target.mainOf !== pathname) return;

    function focusMain() {
      // A route's loading fallback is replaced by the page, so wait for the page
      const main = column?.querySelector<HTMLElement>('#main-content:not([aria-busy="true"])');
      if (!main) return false;
      focusTarget.current = null;
      main.focus({ preventScroll: true });
      return true;
    }
    if (focusMain()) return;
    const observer = new MutationObserver(() => {
      if (focusMain()) observer.disconnect();
    });
    observer.observe(column, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [sidebarOpen, pathname]);

  if (signedOutElsewhere) {
    return (
      <main id="main-content" tabIndex={-1} className="flex items-center justify-center py-32">
        <div className="text-center max-w-md px-6">
          <h1 className="text-2xl font-bold text-fn-text-primary mb-4">Signed out</h1>
          <p className="text-fn-text-secondary">You signed out in another window. Opening the sign-in page…</p>
        </div>
      </main>
    );
  }

  return (
    <SidebarContext.Provider value={{ openSidebar }}>
      <DraftContext.Provider value={drafts}>
        <div className="flex min-h-screen">
          <Sidebar
            user={user}
            isOpen={sidebarOpen}
            onClose={() => closeSidebar('opener')}
            onNavigate={href => closeSidebar({ mainOf: href })}
          />
          <div ref={contentRef} inert={sidebarOpen} className="flex-1 flex flex-col min-w-0">
            {children}
          </div>
        </div>
      </DraftContext.Provider>
    </SidebarContext.Provider>
  );
}
