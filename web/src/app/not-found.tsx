import Link from 'next/link';

import { LimpFigure } from '@/components/not-found/LimpFigure';

export default function NotFound() {
  return (
    <main id="main-content" tabIndex={-1} className="min-h-screen bg-fn-bg-secondary flex flex-col items-center justify-center gap-8 px-6 py-10">
      <div className="text-center max-w-md">
        <h1 className="text-2xl font-bold text-fn-text-primary mb-4">
          Page not found
        </h1>
        <p className="text-fn-text-secondary mb-6">
          The page you&apos;re looking for doesn&apos;t exist or has been moved.
        </p>
        <Link href="/" className="link">
          Return to home
        </Link>
      </div>
      <div className="w-full max-w-md">
        <LimpFigure />
      </div>
    </main>
  );
}
