import { FICTIONAL_ONLY } from '@/lib/pilot';

interface FictionalOnlyCheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  invalid: boolean;
}

export function FictionalOnlyCheckbox({ checked, onChange, invalid }: FictionalOnlyCheckboxProps) {
  return (
    <label className="flex items-start gap-3 cursor-pointer py-2 min-h-[44px]">
      <input
        type="checkbox"
        name="fictionalOnly"
        required
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        aria-invalid={invalid}
        className="mt-1 h-4 w-4 shrink-0 rounded border-fn-border text-fn-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-fn-accent focus-visible:outline-offset-2"
      />
      <span className="text-sm text-fn-text-primary">{FICTIONAL_ONLY.statement}</span>
    </label>
  );
}
