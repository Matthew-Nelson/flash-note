'use client';

import { useConfirmNavigation } from '@/hooks/use-draft-guard';
import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LogoutButton } from '@/components/auth';

interface SidebarProps {
  user: { email: string };
  isOpen: boolean;
  onClose: () => void;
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
  comingSoon = false,
  onNavigate,
}: {
  href: string;
  label: string;
  pathname: string;
  comingSoon?: boolean;
  onNavigate?: () => void;
}) {
  const confirmNavigation = useConfirmNavigation();
  const active = isActive(pathname, href);
  return (
    <li>
      <Link
        onNavigate={event => {
          if (confirmNavigation(href)) onNavigate?.();
          else event.preventDefault();
        }}
        href={href}
        aria-current={active ? 'page' : undefined}
        className="flex items-center gap-3 px-3 py-2 min-h-[44px] rounded-fn-sm text-fn-sm font-medium
                   text-fn-sidebar-text hover:bg-fn-sidebar-hover transition-colors
                   aria-[current=page]:bg-fn-sidebar-active aria-[current=page]:text-fn-sidebar-text-active"
      >
        {label}
        {comingSoon && (
          <span className="text-fn-2xs text-fn-sidebar-text ml-auto">
            Soon
          </span>
        )}
      </Link>
    </li>
  );
}

function SidebarContent({
  user,
  onNavigate,
}: {
  user: { email: string };
  onNavigate?: () => void;
}) {
  const confirmNavigation = useConfirmNavigation();
  const pathname = usePathname();
  const initial = user.email.charAt(0).toUpperCase();

  return (
    <nav
      aria-label="Main navigation"
      className="w-fn-sidebar bg-fn-sidebar-bg flex flex-col flex-shrink-0 h-screen sticky top-0 overflow-y-auto"
    >
      {/* Logo header */}
      <div className="p-5 pb-4 flex items-center gap-2.5">
        <span className="wordmark text-2xl text-white">
          FlashNote
        </span>
      </div>

      {/* New Note CTA */}
      <div className="px-3 pb-4">
        <Link
          onNavigate={event => {
            if (confirmNavigation('/dashboard/notes/new')) onNavigate?.();
            else event.preventDefault();
          }}
          href="/dashboard/notes/new"
          className="flex items-center justify-center gap-2 w-full py-2.5 min-h-[44px] rounded-fn-base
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

      {/* CORE section */}
      <div className="px-5 py-2">
        <span className="text-fn-2xs font-semibold text-fn-sidebar-text uppercase tracking-fn-wider">
          Core
        </span>
      </div>
      <ul className="px-3 space-y-1 mb-2">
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

      {/* MANAGE section */}
      <div className="px-5 py-2">
        <span className="text-fn-2xs font-semibold text-fn-sidebar-text uppercase tracking-fn-wider">
          Manage
        </span>
      </div>
      <ul className="px-3 space-y-1 flex-1">
        <NavItem
          href="/dashboard/templates"
          label="Templates"
          pathname={pathname}
          comingSoon
          onNavigate={onNavigate}
        />
        <NavItem
          href="/dashboard/settings"
          label="Settings"
          pathname={pathname}
          onNavigate={onNavigate}
        />
      </ul>

      {/* User footer */}
      <div className="px-3 py-4 border-t border-white/10">
        <div className="flex items-center gap-3 px-2 mb-3">
          <div
            className="w-8 h-8 rounded-full bg-fn-primary flex items-center justify-center
                          text-white text-fn-xs font-semibold flex-shrink-0"
            aria-hidden="true"
          >
            {initial}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-fn-sm text-fn-sidebar-text-active truncate">{user.email}</p>
          </div>
        </div>
        <LogoutButton />
      </div>
    </nav>
  );
}

export function Sidebar({ user, isOpen, onClose }: SidebarProps) {
  // Escape key closes mobile drawer
  useEffect(() => {
    if (!isOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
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
        inert={!isOpen}
        className={`fixed inset-y-0 left-0 z-40 lg:hidden transition-transform duration-200 ${
          isOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <SidebarContent user={user} onNavigate={onClose} />
      </div>
    </>
  );
}
