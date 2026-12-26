interface OriginalSessionNotesProps {
  shorthand: string;
  /** Omit both to let the panel track itself. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** Collapsed copy of the clinician's shorthand, shown while a note is generated and reviewed. */
export function OriginalSessionNotes({ shorthand, open, onOpenChange }: OriginalSessionNotesProps) {
  return (
    <details
      open={open}
      onToggle={(e) => onOpenChange?.(e.currentTarget.open)}
      className="mb-4 rounded-fn-base border border-fn-border bg-fn-primary-50 print:hidden"
    >
      <summary className="cursor-pointer px-4 py-3 font-semibold text-fn-primary text-sm">
        Original session notes
      </summary>
      <p className="whitespace-pre-wrap break-words px-4 pb-4 leading-relaxed">{shorthand}</p>
    </details>
  );
}
