import Link from 'next/link';
import { config } from '@/server/db/config';

export function Footer() {
  return (
    <footer className="bg-fn-bg-inverse text-fn-text-inverse py-12">
      <div className="max-w-7xl mx-auto px-6">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
          <div className="col-span-2 md:col-span-1">
            <div className="wordmark text-xl text-white mb-4">FlashNote</div>
            <p className="text-sm text-fn-sidebar-text">
              AI-powered documentation for physical therapists.
            </p>
          </div>
          {!config.PILOT_MODE && (
            <div>
              <p className="font-semibold text-white mb-4">Product</p>
              <ul className="space-y-2 text-sm text-fn-sidebar-text">
                <li>
                  <Link href="/pricing" className="inline-flex items-center min-h-[44px] hover:text-white transition-colors">
                    Pricing
                  </Link>
                </li>
              </ul>
            </div>
          )}
          <div>
            <p className="font-semibold text-white mb-4">Support</p>
            <ul className="space-y-2 text-sm text-fn-sidebar-text">
              <li>
                <Link href="/#demo" className="inline-flex items-center min-h-[44px] hover:text-white transition-colors">
                  Note example
                </Link>
              </li>
              <li>
                <a href="mailto:support@flashnote.co" className="inline-flex items-center min-h-[44px] hover:text-white transition-colors">
                  Contact
                </a>
              </li>
            </ul>
          </div>
          <div>
            <p className="font-semibold text-white mb-4">Legal</p>
            <ul className="space-y-2 text-sm text-fn-sidebar-text">
              <li>
                <Link href="/privacy" className="inline-flex items-center min-h-[44px] hover:text-white transition-colors">
                  Privacy Policy
                </Link>
              </li>
              <li>
                <Link href="/terms" className="inline-flex items-center min-h-[44px] hover:text-white transition-colors">
                  Terms of Service
                </Link>
              </li>
              {!config.PILOT_MODE && (
                <li>
                  <Link href="/baa" className="inline-flex items-center min-h-[44px] hover:text-white transition-colors">
                    BAA
                  </Link>
                </li>
              )}
            </ul>
          </div>
        </div>
        <div className="border-t border-fn-text-inverse/20 mt-8 pt-8 text-sm text-center text-fn-sidebar-text">
          &copy; {new Date().getFullYear()} FlashNote. All rights reserved.
        </div>
      </div>
    </footer>
  );
}
