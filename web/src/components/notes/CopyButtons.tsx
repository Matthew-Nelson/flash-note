'use client';

import { useEffect, useRef, useState } from 'react';

async function writeToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Icon-only copy button for individual SOAP sections. Sits in the section's gutter from `xl`. */
export function SectionCopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const [fallbackText, setFallbackText] = useState<string | null>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current !== null) clearTimeout(timeoutRef.current);
    };
  }, []);

  async function handleCopy() {
    const success = await writeToClipboard(text);
    if (success) {
      setCopied(true);
      setFallbackText(null);
      if (timeoutRef.current !== null) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => setCopied(false), 2000);
    } else {
      setFallbackText(text);
    }
  }

  return (
    <div className="relative">
      <button
        type="button"
        ref={copyRef}
        onClick={handleCopy}
        aria-label={label}
        className="inline-flex items-center justify-center min-w-fn-control min-h-fn-control px-1 text-fn-text-secondary hover:text-fn-text-primary transition-colors rounded border border-transparent hover:border-fn-border cursor-pointer"
      >
        {copied ? (
          <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
            <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
          </svg>
        ) : (
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
          </svg>
        )}
      </button>
      <span aria-live="polite" aria-atomic="true" className="sr-only">
        {copied ? 'Copied to clipboard' : ''}
      </span>
      {fallbackText !== null && (
        // The gutter is too narrow for it
        <div className="mt-2 xl:absolute xl:z-10 xl:w-80 xl:p-2 xl:rounded-fn-base xl:border xl:border-fn-border xl:bg-fn-bg-card">
          <p className="text-fn-2xs text-fn-text-secondary mb-1">
            Clipboard unavailable — Select All to copy manually:
          </p>
          <textarea
            readOnly
            value={fallbackText}
            className="input-field w-full text-fn-2xs font-mono p-2 resize-none"
            rows={4}
            aria-label={`${label} — manual copy fallback`}
          />
          <button
            type="button"
            className="min-h-fn-control text-sm text-fn-primary underline"
            onClick={() => {
              setFallbackText(null);
              copyRef.current?.focus();
            }}
          >
            Close manual copy
          </button>
        </div>
      )}
    </div>
  );
}

/** Icon + text copy button: "Copy All" in the action bar, and the billing codes. */
export function FullCopyButton({
  text,
  label,
  visibleText = 'Copy All',
}: {
  text: string;
  label: string;
  visibleText?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [manualCopy, setManualCopy] = useState(false);
  const copyRef = useRef<HTMLButtonElement>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current !== null) clearTimeout(timeoutRef.current);
    };
  }, []);

  async function handleCopy() {
    const success = await writeToClipboard(text);
    if (success) {
      setCopied(true);
      setManualCopy(false);
      if (timeoutRef.current !== null) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => setCopied(false), 2000);
    } else {
      setCopied(false);
      setManualCopy(true);
    }
  }

  return (
    <div>
      <button
        type="button"
        ref={copyRef}
        onClick={handleCopy}
        aria-label={label}
        className="btn-secondary gap-2 px-3"
      >
        {copied ? (
          <>
            <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
              <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
            </svg>
            Copied!
          </>
        ) : (
          <>
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
            </svg>
            {visibleText}
          </>
        )}
      </button>
      <span aria-live="polite" aria-atomic="true" className="sr-only">
        {manualCopy ? 'Clipboard unavailable. Select the text to copy manually.' : copied ? 'Copied to clipboard' : ''}
      </span>
      {manualCopy && (
        <div className="mt-2 w-full sm:w-80 max-w-full">
          <p className="text-fn-2xs text-fn-text-secondary mb-1">
            Clipboard unavailable — Select All to copy manually:
          </p>
          <textarea
            readOnly
            value={text}
            className="input-field w-full text-fn-2xs font-mono p-2 resize-none"
            rows={4}
            aria-label={`${label} — manual copy fallback`}
          />
          <button
            type="button"
            className="min-h-fn-control text-sm text-fn-primary underline"
            onClick={() => {
              setManualCopy(false);
              copyRef.current?.focus();
            }}
          >
            Close manual copy
          </button>
        </div>
      )}
    </div>
  );
}
