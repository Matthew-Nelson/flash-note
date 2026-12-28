/** Step indicator rendered above the form */
export function StepIndicator({ activeStep }: { activeStep: 1 | 2 }) {
  return (
    <nav aria-label="Form steps" className="flex items-center gap-2 mb-4 text-center print:hidden">
      <div className="flex items-center gap-2">
        <span
          className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-semibold ${
            activeStep === 1
              ? 'bg-fn-primary text-white'
              : 'bg-fn-success text-white'
          }`}
          aria-current={activeStep === 1 ? 'step' : undefined}
        >
          {activeStep === 1 ? '1' : '✓'}
        </span>
        <span
          className={`text-fn-sm font-medium ${
            activeStep === 1 ? 'text-fn-text-primary' : 'text-fn-text-secondary'
          }`}
        >
          Enter Notes
        </span>
      </div>
      <div className="flex-1 h-px bg-fn-border mx-1" aria-hidden="true" />
      <div className="flex items-center gap-2">
        <span
          className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-semibold ${
            activeStep === 2
              ? 'bg-fn-primary text-white'
              : 'bg-fn-bg-secondary text-fn-text-secondary border border-fn-border'
          }`}
          aria-current={activeStep === 2 ? 'step' : undefined}
        >
          2
        </span>
        <span
          className={`text-fn-sm font-medium ${
            activeStep === 2 ? 'text-fn-text-primary' : 'text-fn-text-secondary'
          }`}
        >
          Review &amp; Save
        </span>
      </div>
    </nav>
  );
}
