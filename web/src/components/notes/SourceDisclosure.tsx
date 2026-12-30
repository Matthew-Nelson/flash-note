export interface SourceDisclosureProps {
  title: string;
  text: string;
  /** Shown under the title even while collapsed. */
  hint?: string;
  /** Omit both to let the panel track itself. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** Collapsed copy of something a note was written from. */
export function SourceDisclosure({ title, text, hint, open, onOpenChange }: SourceDisclosureProps) {
  return (
    <details
      open={open}
      onToggle={(e) => onOpenChange?.(e.currentTarget.open)}
      className="mb-2 rounded-fn-base border border-fn-border bg-fn-primary-50 print:hidden"
    >
      <summary className="cursor-pointer px-3 py-[calc((var(--fn-control-h)-1.25rem)/2)] font-semibold text-fn-primary text-fn-sm">
        {title}
        {hint && <span className="block sm:inline sm:ml-3 font-normal text-fn-text-secondary">{hint}</span>}
      </summary>
      <p className="whitespace-pre-wrap break-words px-3 pb-3 text-base leading-relaxed">{text}</p>
    </details>
  );
}
