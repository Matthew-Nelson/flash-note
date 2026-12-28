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
      className="mb-4 rounded-fn-base border border-fn-border bg-fn-primary-50 print:hidden"
    >
      <summary className="cursor-pointer px-4 py-3 font-semibold text-fn-primary text-sm">
        {title}
        {hint && <span className="mt-1 block font-normal text-fn-text-secondary">{hint}</span>}
      </summary>
      <p className="whitespace-pre-wrap break-words px-4 pb-4 leading-relaxed">{text}</p>
    </details>
  );
}
