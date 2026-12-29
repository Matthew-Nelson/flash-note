import { type InputHTMLAttributes, type ReactNode, forwardRef } from 'react';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  hint?: ReactNode;
  invalid?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ label, error, hint, invalid, className = '', id, ...props }, ref) => {
    const inputId = id || props.name;
    const hasError = Boolean(error) || Boolean(invalid);

    return (
      <div className="w-full">
        {label && (
          <label htmlFor={inputId} className="label block text-sm mb-1.5">
            {label}
          </label>
        )}
        <input
          ref={ref}
          id={inputId}
          className={`input-field w-full px-3 py-2 ${hasError ? 'input-field-error' : ''} ${className}`}
          data-empty={props.type === 'date' ? !props.value : undefined}
          aria-invalid={hasError}
          aria-describedby={error ? `${inputId}-error` : undefined}
          {...props}
        />
        {error && (
          <p id={`${inputId}-error`} className="mt-1.5 text-sm text-fn-error" role="alert">
            {error}
          </p>
        )}
        {hint && !error && (
          <p className="mt-1.5 text-sm text-fn-text-muted">{hint}</p>
        )}
      </div>
    );
  }
);

Input.displayName = 'Input';
