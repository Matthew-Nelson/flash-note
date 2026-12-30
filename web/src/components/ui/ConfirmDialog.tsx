'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Button } from './Button';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  confirmVariant?: 'primary' | 'destructive';
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
  loading?: boolean;
  errorMessage?: string | null;
  /** Optional status announcement (e.g. "Patient archived.") — rendered inside the
   *  visually-hidden aria-live region. Takes precedence over loading copy. */
  statusMessage?: string | null;
}

/**
 * Shared destructive-action confirmation modal.
 *
 * Destructive confirmations:
 *  - role="dialog", aria-modal="true", aria-labelledby on heading
 *  - Initial focus MUST go to Cancel button (safer default), NOT the destructive CTA
 *  - Tab cycles within modal (focus trap); closing returns focus to where it was
 *  - Escape closes (equivalent to Cancel)
 *  - Backdrop click closes (equivalent to Cancel); both are ignored while loading
 *  - Body scroll locked while open
 *  - Unconditional aria-live region (Rule 13) announces loading + errors + success
 */
export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel,
  confirmVariant = 'primary',
  onConfirm,
  onCancel,
  loading = false,
  errorMessage = null,
  statusMessage = null,
}: ConfirmDialogProps): React.ReactElement | null {
  const titleId = useId();
  const bodyId = useId();
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  // Capture a stable reference to the onCancel callback so the Escape/Tab
  // handler below doesn't re-register on every prop change. We still want
  // the handler to call the *latest* onCancel — closure via ref.
  const onCancelRef = useRef(onCancel);
  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement;
    return (): void => {
      // Unless the page has already moved focus somewhere better
      if (opener instanceof HTMLElement && document.activeElement === document.body) opener.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;

    // Lock body scroll while modal is open.
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    // Initial focus lands on Cancel (safer default).
    cancelButtonRef.current?.focus();

    const handleKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        if (loading) return;
        e.preventDefault();
        onCancelRef.current();
        return;
      }
      if (e.key !== 'Tab' || e.ctrlKey || e.metaKey) return;

      // Focus trap: move focus here for every Tab. Safari's own Tab skips buttons, and
      // focus may be on no control at all, after a click on the text or while loading.
      const root = dialogRef.current;
      if (!root) return;
      e.preventDefault();
      const focusables = [
        ...root.querySelectorAll<HTMLElement>(
          'button:enabled, [href], input:enabled, select:enabled, textarea:enabled, [tabindex]:not([tabindex="-1"])',
        ),
      ];
      const current = focusables.findIndex((element) => element === document.activeElement);
      const next = e.shiftKey ? current - 1 : current + 1;
      (focusables.at(next < 0 ? -1 : next % focusables.length) ?? root).focus();
    };
    window.addEventListener('keydown', handleKey);
    return (): void => {
      window.removeEventListener('keydown', handleKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, loading]);

  if (!open) return null;

  // Live-region content priority: error > status > loading-hint > empty.
  const liveText = errorMessage
    ? errorMessage
    : statusMessage
      ? statusMessage
      : loading
        ? 'Working...'
        : '';

  const handleBackdropClick = (): void => {
    if (loading) return;
    onCancel();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop: rendered as a <button> so keyboard users get the same
          "click outside to dismiss" affordance and jsx-a11y is satisfied. */}
      <button
        type="button"
        aria-label="Close dialog"
        tabIndex={-1}
        className="absolute inset-0 w-full h-full bg-black/40 cursor-default"
        onClick={handleBackdropClick}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        className="outline-none relative w-full max-w-md rounded-fn-base bg-white p-4 text-left whitespace-normal shadow-lg"
      >
        <h2
          id={titleId}
          className="text-fn-lg font-semibold text-fn-text-primary tracking-fn-tight"
        >
          {title}
        </h2>
        <div id={bodyId} className="mt-2 text-fn-base text-fn-text-secondary">
          {body}
        </div>

        {/* Rule 13: aria-live region is unconditionally rendered so screen readers
            pick up loading/error/success announcements when content changes inside. */}
        <div
          aria-live={errorMessage ? 'assertive' : 'polite'}
          aria-atomic="true"
          className="sr-only"
        >
          {liveText}
        </div>

        {errorMessage && (
          <p role="alert" className="mt-2 text-fn-base text-fn-error">
            {errorMessage}
          </p>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <Button
            ref={cancelButtonRef}
            variant="secondary"
            onClick={onCancel}
            disabled={loading}
          >
            {cancelLabel}
          </Button>
          <Button
            variant={confirmVariant}
            loading={loading}
            onClick={() => void onConfirm()}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
