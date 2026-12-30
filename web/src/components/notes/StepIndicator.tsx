const STEPS = ['Enter Notes', 'Review & Save'];

/** Step indicator rendered above the form */
export function StepIndicator({ activeStep }: { activeStep: 1 | 2 }) {
  return (
    <nav aria-label="Form steps" className="flex items-center gap-2 mb-2 text-fn-xs leading-5 print:hidden">
      {STEPS.map((label, index) => {
        const step = index + 1;
        const active = step === activeStep;
        return (
          <span key={label} className="contents">
            {index > 0 && <span aria-hidden="true" className="text-fn-text-secondary">›</span>}
            <span
              aria-current={active ? 'step' : undefined}
              className={active ? 'font-semibold text-fn-text-primary' : 'text-fn-text-secondary'}
            >
              <span>{step < activeStep ? '✓' : step}</span> <span>{label}</span>
            </span>
          </span>
        );
      })}
    </nav>
  );
}
