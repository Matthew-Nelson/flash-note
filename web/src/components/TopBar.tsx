'use client';

import { useConfirmNavigation } from '@/hooks/use-draft-guard';
import Link from 'next/link';
import { useSidebar } from './DashboardShell';

interface TopBarProps {
  title: string;
  backHref?: string;
  hasPageHeading?: boolean;
  children?: React.ReactNode;
}

export function TopBar({ title, backHref, hasPageHeading, children }: TopBarProps) {
  const confirmNavigation = useConfirmNavigation();
  const Title = hasPageHeading ? 'span' : 'h1';
  const { openSidebar } = useSidebar();

  return (
    <header className="print:hidden sticky top-0 z-20 flex items-center justify-between h-fn-bar px-4 sm:px-6 border-b border-fn-border bg-fn-bg-card">
      <div className="flex items-center gap-1 min-w-0">
        {/* Hamburger — visible on mobile only */}
        <button
          aria-label="Open navigation menu"
          onClick={event => openSidebar(event.currentTarget)}
          className="lg:hidden -ml-2 min-w-fn-control min-h-fn-control flex items-center justify-center
                     rounded-fn-sm text-fn-text-secondary hover:bg-fn-bg-secondary transition-colors"
        >
          <svg
            aria-hidden="true"
            className="w-6 h-6"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M4 6h16M4 12h16M4 18h16"
            />
          </svg>
        </button>

        {/* Back button — optional */}
        {backHref && (
          <Link
            onNavigate={event => { if (!confirmNavigation(backHref)) event.preventDefault(); }}
            href={backHref}
            aria-label="Go back"
            className="lg:-ml-2 min-w-fn-control min-h-fn-control flex items-center justify-center
                       rounded-fn-sm text-fn-text-secondary hover:bg-fn-bg-secondary transition-colors"
          >
            <svg
              aria-hidden="true"
              className="w-5 h-5"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M15 19l-7-7 7-7"
              />
            </svg>
          </Link>
        )}

        <Title
          className={hasPageHeading
            ? 'text-fn-sm font-medium text-fn-text-secondary'
            : 'text-fn-lg font-semibold text-fn-text-primary'}
        >
          {title}
        </Title>
      </div>

      {children && (
        <div className="flex items-center gap-2">
          {children}
        </div>
      )}
    </header>
  );
}
