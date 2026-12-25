import Link from 'next/link';
import { type ReactNode } from 'react';
import { Movement } from '../Movement';
import { BetaBadge } from '../BetaBadge';

interface AuthLayoutProps {
  title?: string;
  subtitle?: string;
  footer?: ReactNode;
  children: ReactNode;
}

export function AuthLayout({ title, subtitle, footer, children }: AuthLayoutProps) {
  return (
    <main id="main-content" tabIndex={-1} className="min-h-screen grid lg:grid-cols-[2fr_3fr]">
      <div aria-hidden="true" className="hidden lg:flex bg-fn-sidebar-bg text-[#d2edaa] items-center justify-center">
        <div className="w-full max-w-xl px-10"><Movement /></div>
      </div>
      <div className="flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8">
        <div className="sm:mx-auto sm:w-full sm:max-w-md">
          <Link href="/" className="flex justify-center items-center gap-2">
            <span className="text-3xl wordmark text-fn-text-primary">FlashNote</span>
            <BetaBadge />
          </Link>
          {title && (
            <h1 className="mt-8 text-center display-type text-4xl text-fn-text-primary">
              {title}
            </h1>
          )}
          {subtitle && (
            <p className="mt-2 text-center text-sm text-fn-text-secondary">
              {subtitle}
            </p>
          )}
        </div>

        <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
          <div className="card shadow-fn-base p-6 sm:p-8">
            {children}
          </div>
          {footer && (
            <div className="mt-6 text-center">
              {footer}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
