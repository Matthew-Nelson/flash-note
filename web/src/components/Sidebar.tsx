'use client';

import { useConfirmNavigation } from '@/hooks/use-draft-guard';
import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LogoutButton } from '@/components/auth';

interface SidebarProps {
  user: { email: string };
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (href: string) => void;
}

function isActive(pathname: string, href: string): boolean {
  if (href === '/dashboard') {
    return pathname === '/dashboard';
  }
  return pathname === href || pathname.startsWith(href + '/');
}

function NavItem({
  href,
  label,
  pathname,
  onNavigate,
}: {
  href: string;
  label: string;
  pathname: string;
  onNavigate?: (href: string) => void;
}) {
  const confirmNavigation = useConfirmNavigation();
  const active = isActive(pathname, href);
  return (
    <li>
      <Link
        onNavigate={event => {
          if (confirmNavigation(href)) onNavigate?.(href);
          else event.preventDefault();
        }}
        href={href}
        aria-current={active ? 'page' : undefined}
        className="flex items-center px-2 min-h-fn-control rounded-fn-sm text-fn-sm font-medium
                   text-fn-sidebar-text hover:bg-fn-sidebar-hover transition-colors
                   aria-[current=page]:bg-fn-sidebar-active aria-[current=page]:text-fn-sidebar-text-active
                   aria-[current=page]:shadow-[inset_3px_0_#d2edaa]"
      >
        {label}
      </Link>
    </li>
  );
}

function SidebarContent({
  user,
  onNavigate,
  closeButton,
}: {
  user: { email: string };
  onNavigate?: (href: string) => void;
  closeButton?: React.ReactNode;
}) {
  const confirmNavigation = useConfirmNavigation();
  const pathname = usePathname();

  return (
    <nav
      aria-label="Main navigation"
      className="w-fn-sidebar bg-fn-sidebar-bg flex flex-col flex-shrink-0 h-screen sticky top-0 overflow-y-auto"
    >
      {/* Logo header */}
      <div className="h-fn-bar flex-shrink-0 px-4 flex items-center border-b border-white/10">
        <span className="wordmark text-xl text-white">
          FlashNote
        </span>
        {closeButton}
      </div>

      {/* New Note CTA */}
      <div className="p-2">
        <Link
          onNavigate={event => {
            if (confirmNavigation('/dashboard/notes/new')) onNavigate?.('/dashboard/notes/new');
            else event.preventDefault();
          }}
          href="/dashboard/notes/new"
          className="flex items-center justify-center gap-2 w-full min-h-fn-control rounded-fn-base
                     bg-[#d2edaa] text-fn-text-primary text-fn-sm font-semibold
                     hover:bg-white transition-colors cursor-pointer"
        >
          <svg
            aria-hidden="true"
            className="w-4 h-4"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M12 4v16m8-8H4"
            />
          </svg>
          New Note
        </Link>
      </div>

      <ul aria-label="Core" className="px-2 pb-2">
        <NavItem
          href="/dashboard"
          label="Dashboard"
          pathname={pathname}
          onNavigate={onNavigate}
        />
        <NavItem
          href="/dashboard/notes"
          label="Notes"
          pathname={pathname}
          onNavigate={onNavigate}
        />
        <NavItem
          href="/dashboard/patients"
          label="Patients"
          pathname={pathname}
          onNavigate={onNavigate}
        />
      </ul>

      <ul aria-label="Manage" className="mx-2 pt-2 flex-1 border-t border-white/10">
        <NavItem
          href="/dashboard/settings"
          label="Settings"
          pathname={pathname}
          onNavigate={onNavigate}
        />
      </ul>

      {/* User footer */}
      <div className="p-2 border-t border-white/10">
        <p title={user.email} className="px-2 pt-1 pb-2 text-fn-xs text-fn-sidebar-text-active truncate">{user.email}</p>
        <LogoutButton inSidebar />
      </div>
    </nav>
  );
}

export function Sidebar({ user, isOpen, onClose, onNavigate }: SidebarProps) {
  const drawerRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (isOpen) closeButtonRef.current?.focus();
  }, [isOpen]);

  // Escape closes the mobile drawer, and Tab stays inside it
  useEffect(() => {
    if (!isOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
      if (e.key !== 'Tab') return;
      // `inert` covers the page but not what sits outside the shell, such as the skip link
      const items = drawerRef.current?.querySelectorAll<HTMLElement>('a[href], button:not([disabled])');
      if (!items?.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement;
      // A click on an empty part of the drawer leaves focus on none of its items
      const outside = !drawerRef.current?.contains(current);
      if (outside || current === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  return (
    <>
      {/* Desktop sidebar — always visible at lg+ */}
      {/* Desktop nav does NOT auto-close (it's never "open" — always visible) */}
      <div className="hidden lg:flex">
        <SidebarContent user={user} />
      </div>

      {/* Mobile overlay backdrop */}
      {isOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/50 lg:hidden"
          aria-hidden="true"
          onClick={onClose}
        />
      )}

      {/* Mobile drawer — closes on confirmed navigation */}
      <div
        ref={drawerRef}
        {...(isOpen && { role: 'dialog', 'aria-modal': true, 'aria-label': 'Navigation menu' })}
        inert={!isOpen}
        className={`fixed inset-y-0 left-0 z-40 lg:hidden transition-transform duration-200 ${
          isOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <SidebarContent
          user={user}
          onNavigate={onNavigate}
          closeButton={
            <button
              ref={closeButtonRef}
              type="button"
              aria-label="Close navigation menu"
              onClick={onClose}
              className="ml-auto -mr-2 min-w-fn-control min-h-fn-control flex items-center justify-center
                         rounded-fn-sm text-fn-sidebar-text-active hover:bg-fn-sidebar-hover transition-colors"
            >
              <svg aria-hidden="true" className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          }
        />
      </div>
    </>
  );
}
