import { useId, type InputHTMLAttributes, type Ref } from 'react';

interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string | undefined;
  hint?: string;
  ref?: Ref<HTMLInputElement>;
}

/**
 * Labelled input with accessible error wiring: the label is linked to the input, the error
 * message is announced by screen readers (aria-describedby + aria-invalid), and the
 * red ring is not the only signal (text explains what is wrong).
 * React 19 passes `ref` as a normal prop, which React Hook Form's register() needs.
 */
export function TextField({
  label,
  error,
  hint,
  id,
  ref,
  className = '',
  ...props
}: TextFieldProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const describedBy = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;

  return (
    <div className={className}>
      <label htmlFor={inputId} className="block text-sm font-medium text-slate-800">
        {label}
      </label>
      <input
        id={inputId}
        ref={ref}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={`mt-1 block w-full rounded-lg border-0 bg-white px-3 py-2 text-sm shadow-sm ops:py-3 ops:text-lg ring-1 ring-inset focus:ring-2 focus:ring-inset focus:outline-none ${
          error ? 'ring-red-400 focus:ring-red-600' : 'ring-slate-300 focus:ring-blue-600'
        }`}
        {...props}
      />
      {error ? (
        <p id={`${inputId}-error`} className="mt-1 text-sm text-red-700">
          {error}
        </p>
      ) : hint ? (
        <p id={`${inputId}-hint`} className="mt-1 text-xs text-slate-500">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
