import type { Metadata } from 'next';
import Link from 'next/link';
import { MarketingNav } from '@/components/MarketingNav';
import { Footer } from '@/components/Footer';
import { Movement } from '@/components/Movement';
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
          <figure className="relative overflow-hidden bg-fn-sidebar-bg text-white rounded-fn-lg px-5 sm:px-12 py-10 sm:py-14">
            <div className="absolute -right-1/4 -top-16 sm:-top-32 w-[85%] text-[#bcde99]"><Movement /></div>
            <figcaption className="relative eyebrow w-fit bg-fn-sidebar-bg">Session shorthand</figcaption>
            <p className="relative font-mono text-sm mt-4 mb-8 w-fit bg-fn-sidebar-bg leading-relaxed">
              L knee flex 95° → 110°<br />stairs easier, cont HEP
            </p>
            <div className="relative bg-fn-bg-card text-fn-text-primary px-6 sm:px-8 py-7 rounded-fn-sm">
              <div className="flex justify-between items-baseline pb-4 mb-4 border-b border-fn-border">
                <span className="display-type text-3xl">Daily note</span>
                <span className="eyebrow text-fn-primary">Draft</span>
              </div>
              <p className="eyebrow text-fn-text-secondary mb-2">Objective</p>
              <p className="leading-relaxed">Left knee flexion improved from <mark>95° to 110°</mark>.</p>
            </div>
          </figure>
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
