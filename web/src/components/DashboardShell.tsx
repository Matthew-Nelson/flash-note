'use client';

import { DraftContext } from '@/hooks/use-draft-guard';
import { followOtherUserSignIn } from '@/lib/sign-in';
import { followSignOutElsewhere, isSigningOut, watchSigningOut } from '@/lib/sign-out';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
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
  user: { id: string; email: string };
  children: React.ReactNode;
}

export function DashboardShell({ user, children }: DashboardShellProps) {
  const [drafts] = useState(() => new Set<symbol>());
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sessionTaken, setSessionTaken] = useState<string | null>(null);
  // A store and not state, because sign-out runs in a transition, which would hold a state update back
  const signingOut = useSyncExternalStore(watchSigningOut, isSigningOut, () => false);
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

  // Rule 4: this user's session is gone for every window, so none may keep showing patient data
  useEffect(() => {
    // Flushed, or an unsaved draft would raise the browser's "Leave site?" prompt
    // with the patient data still behind it. The event clears what was typed; the
    // state removes the rest, such as names and saved notes the server sent.
    const clear = (message: string) => flushSync(() => {
      window.dispatchEvent(new CustomEvent('flashnote:logout'));
      setSessionTaken(message);
    });
    const stopSignOut = followSignOutElsewhere(() =>
      clear('You signed out in another window. Opening the sign-in page…'));
    const stopSignIn = followOtherUserSignIn(user.id, () =>
      clear('Another account signed in. Opening its dashboard…'));
    return () => {
      stopSignOut();
      stopSignIn();
    };
  }, [user.id]);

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

  return (
    <>
      {/* Always here, so that a change is read out */}
      <p className="sr-only" aria-live="polite">
        {sessionTaken ?? (signingOut && 'Signing out…')}
      </p>
      {sessionTaken ? (
        <main id="main-content" tabIndex={-1} className="flex items-center justify-center py-32">
          <div className="text-center max-w-md px-6">
            <h1 className="text-2xl font-bold text-fn-text-primary mb-4">Signed out</h1>
            <p className="text-fn-text-secondary">{sessionTaken}</p>
          </div>
        </main>
      ) : (
        <SidebarContext.Provider value={{ openSidebar }}>
          <DraftContext.Provider value={drafts}>
            <div className="fn-workspace flex min-h-screen">
              <Sidebar
                user={user}
                isOpen={sidebarOpen}
                onClose={() => closeSidebar('opener')}
                onNavigate={href => closeSidebar({ mainOf: href })}
              />
              {/* Before the hidden page, so that the skip link finds this #main-content first */}
              {signingOut && (
                <main id="main-content" tabIndex={-1} className="flex-1 flex justify-center py-32 px-6">
                  <h1 className="text-2xl font-bold text-fn-text-primary">Signing out…</h1>
                </main>
              )}
              {/* Hidden and not removed, so that a failed sign-out can bring the page back */}
              <div
                ref={contentRef}
                inert={sidebarOpen}
                hidden={signingOut}
                className={signingOut ? undefined : 'flex-1 flex flex-col min-w-0'}
              >
                {children}
              </div>
            </div>
          </DraftContext.Provider>
        </SidebarContext.Provider>
      )}
    </>
  );
}
