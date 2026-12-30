import { useId, type Ref, type SelectHTMLAttributes } from 'react';
import { cn } from '../../lib/utils';

interface SelectFieldProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  error?: string | undefined;
  hint?: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  /** Text of an empty first option ("— none —"); omit for a required choice. */
  placeholder?: string;
  ref?: Ref<HTMLSelectElement>;
}

/**
 * Labelled native <select>. Native is deliberate: it is accessible, works with every
 * keyboard and screen reader, and on phones opens the OS picker (good for warehouse floors).
 */
export function SelectField({
  label,
  error,
  hint,
  options,
  placeholder,
  id,
  ref,
  className,
  ...props
}: SelectFieldProps) {
  const autoId = useId();
  const selectId = id ?? autoId;
  const describedBy = error ? `${selectId}-error` : hint ? `${selectId}-hint` : undefined;
  return (
    <div className={className}>
      <label htmlFor={selectId} className="block text-sm font-medium text-slate-800">
        {label}
      </label>
      <select
        id={selectId}
        ref={ref}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cn(
          'mt-1 block w-full rounded-lg border-0 bg-white px-3 py-2 text-sm shadow-sm ring-1 ring-inset focus:ring-2 focus:outline-none',
          error ? 'ring-red-400 focus:ring-red-600' : 'ring-slate-300 focus:ring-blue-600',
        )}
        {...props}
      >
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {error ? (
        <p id={`${selectId}-error`} className="mt-1 text-sm text-red-700">
          {error}
        </p>
      ) : hint ? (
        <p id={`${selectId}-hint`} className="mt-1 text-xs text-slate-500">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
