import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { MarketingNav } from '@/components/MarketingNav';
import { Footer } from '@/components/Footer';
import { config } from '@/server/db/config';

export const metadata: Metadata = {
  title: 'Business Associate Agreement | FlashNote',
  description: 'FlashNote Business Associate Agreement (BAA) - HIPAA-compliant terms for covered entities using our service.',
};

export default function BaaPage() {
  // The pilot takes no real patient data, so it must not invite BAA requests
  if (config.PILOT_MODE) redirect('/');

  return (
    <div className="min-h-screen bg-fn-bg-primary">
      <MarketingNav />

      {/* Content */}
      <main id="main-content" tabIndex={-1} className="container mx-auto px-6 py-12 leading-relaxed">
        <article className="max-w-3xl mx-auto">
          <h1 className="text-4xl font-bold text-fn-text-primary mb-2">Business Associate Agreement</h1>
          <p className="text-fn-text-muted mb-8">Version 0.1 &mdash; Draft</p>

          <div className="bg-fn-bg-secondary border border-fn-border rounded-fn-md p-6">
            <p className="text-fn-text-primary font-semibold mb-2">PENDING LEGAL REVIEW</p>
            <p className="text-fn-text-secondary mb-4">
              Our Business Associate Agreement is currently being finalized by legal counsel.
              The final document will be published here before FlashNote is generally available.
            </p>
            <p className="text-fn-text-secondary">
              For questions or to request a BAA, contact us at{' '}
              <a href="mailto:legal@flashnote.co" className="link">legal@flashnote.co</a>.
            </p>
          </div>
        </article>
      </main>

      <Footer />
    </div>
  );
}
