import type { Metadata } from 'next';
import Link from 'next/link';
import { MarketingNav } from '@/components/MarketingNav';
import { Footer } from '@/components/Footer';
import { HeroNoteDemo } from '@/components/landing/HeroNoteDemo';
import { RequestAccess } from '@/components/RequestAccess';
import { config } from '@/server/db/config';

export const metadata: Metadata = {
  openGraph: {
    title: 'FlashNote | SOAP notes for physical therapists',
    description: 'Turn session shorthand into a structured SOAP draft you can review and edit.',
    type: 'website',
    images: [{
      url: '/share.png',
      width: 1200,
      height: 630,
      alt: 'FlashNote Three Frames wordmark and SOAP drafts for physical therapists',
    }],
  },
  twitter: { card: 'summary_large_image' },
};

export default function Home() {
  return (
    <>
      <MarketingNav showPricing={!config.PILOT_MODE} />
      <main id="main-content" tabIndex={-1}>
        <section className="mx-auto max-w-7xl px-6 py-10 lg:py-20 grid lg:grid-cols-2 gap-12 items-center">
          <div>
            <p className="eyebrow text-fn-primary">Built for Physical Therapists</p>
            <h1 className="display-type text-[clamp(3.4rem,6.5vw,6rem)] mt-6">
              Write PT notes <em className="text-fn-primary block">in seconds.</em>
            </h1>
            <p className="mt-6 text-lg leading-relaxed text-fn-text-secondary max-w-md">
              Type your session shorthand. FlashNote turns it into a SOAP draft you can review, edit and copy into your EMR.
            </p>
            <div className="flex flex-wrap items-center gap-6 mt-8">
              <Link href="/signup" className="btn-primary px-6 py-3">
                {config.PILOT_MODE ? 'Use Your Invite' : 'Start Free Trial'} <span aria-hidden="true" className="ml-3">↗</span>
              </Link>
              <Link href="#demo" className="py-3 font-semibold underline underline-offset-4">
                See Demo
              </Link>
            </div>
            <p className="mt-4 text-sm text-fn-text-secondary">
              {config.PILOT_MODE
                ? 'Invite-only evaluation. Use fictional cases only.'
                : '14 days free. No credit card required.'}
            </p>
            {config.PILOT_MODE && (
              <div className="mt-3 max-w-md">
                <RequestAccess />
              </div>
            )}
          </div>
          <HeroNoteDemo />
        </section>

        <section id="demo" className="border-y border-fn-border bg-fn-bg-card">
          <div className="max-w-7xl mx-auto px-6 py-16 lg:py-24 grid lg:grid-cols-[2fr_3fr] gap-10">
            <div>
              <h2 className="eyebrow text-fn-primary">How It Works</h2>
              <p className="display-type text-5xl mt-5">One visit.<br /><em>Four sections.</em></p>
              <p className="mt-6 text-fn-text-secondary leading-relaxed max-w-sm">
                Start with the details you recorded. Review each section against your original notes before copying the final text.
              </p>
              <div className="flex flex-wrap gap-x-5 text-sm text-fn-primary mt-5">
                <Link href="/privacy" className="py-3 underline underline-offset-4">Data privacy</Link>
                {!config.PILOT_MODE && (
                  <Link href="/baa" className="py-3 underline underline-offset-4">Business Associate Agreement</Link>
                )}
              </div>
            </div>
            <div>
              <h2 className="display-type text-3xl mb-5">See the Difference</h2>
              <p className="bg-fn-primary-light p-5 font-mono text-sm leading-relaxed">
                stairs easier. L knee flex 95° → 110°. improved mobility. cont HEP, reassess next visit.
              </p>
              <dl className="divide-y divide-fn-border mt-3">
                {[
                  ['Subjective', 'text-fn-soap-subjective', 'Patient reports less difficulty using stairs.'],
                  ['Objective', 'text-fn-soap-objective', 'Left knee flexion improved from 95° to 110°.'],
                  ['Assessment', 'text-fn-soap-assessment', 'Left knee mobility has improved.'],
                  ['Plan', 'text-fn-soap-plan', 'Continue the home exercise program. Reassess at the next visit.'],
                ].map(([label, color, detail]) => (
                  <div key={label} className="grid sm:grid-cols-[8rem_1fr] gap-2 py-4">
                    <dt className={`font-semibold ${color}`}>{label}</dt>
                    <dd>{detail}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </section>
        {!config.PILOT_MODE && (
          <section className="max-w-7xl mx-auto px-6 py-16 flex flex-wrap items-center justify-between gap-8">
            <div>
              <h2 className="display-type text-4xl sm:text-5xl">Simple, Affordable Pricing</h2>
              <p className="mt-4 text-fn-text-secondary">$29/month for unlimited SOAP notes on the monthly plan.</p>
            </div>
            <Link href="/pricing" className="btn-secondary px-6 py-3">Compare plans <span aria-hidden="true">↗</span></Link>
          </section>
        )}
      </main>
      <Footer />
    </>
  );
}
