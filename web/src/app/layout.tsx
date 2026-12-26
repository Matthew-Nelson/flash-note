import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { Plus_Jakarta_Sans } from 'next/font/google';
import ErrorBoundary from '@/components/ErrorBoundary';
import { config } from '@/server/db/config';
import './globals.css';

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--fn-font-sans',
  display: 'swap',
});

export const metadata: Metadata = {
  metadataBase: new URL(config.WEB_URL),
  title: 'FlashNote - AI SOAP Notes for Physical Therapists',
  description:
    'Turn physical therapy shorthand into a structured SOAP draft you can review, edit, and copy into your EMR.',
  keywords: ['physical therapy', 'SOAP notes', 'PT documentation', 'AI', 'healthcare'],
  icons: {
    icon: [
      { url: '/favicon-16.png', sizes: '16x16', type: 'image/png' },
      { url: '/favicon.png', sizes: '32x32', type: 'image/png' },
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: '/apple-touch-icon.png',
  },
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Reading headers forces dynamic rendering, which is required for per-request
  // CSP nonces. Next.js reads x-nonce from request headers and automatically
  // applies it to all script tags it generates.
  await headers();

  return (
    <html lang="en">
      <body className={plusJakartaSans.variable}>
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:p-4 focus:bg-fn-bg-primary focus:text-fn-accent-primary focus:font-medium focus:underline"
        >
          Skip to main content
        </a>
        <ErrorBoundary>{children}</ErrorBoundary>
      </body>
    </html>
  );
}
