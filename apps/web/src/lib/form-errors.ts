import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { ApiError } from './api-client';

/**
 * Put a failed API call's errors onto a react-hook-form form:
 *   - each `errors[].path` like "body.code" goes under the matching input;
 *   - everything else (or an error without field details) becomes the form-level message.
 * Works for 400 VALIDATION_FAILED, 409 DUPLICATE_CODE, 422 REFERENCE_NOT_FOUND… alike,
 * because the API attaches field paths to all of them.
 *
 * `fieldMap` renames API fields to form fields when they differ (e.g. barcodes → barcodesText).
 */
export function applyApiError<T extends FieldValues>(
  err: unknown,
  setError: UseFormSetError<T>,
  fields: readonly string[],
  fieldMap: Record<string, string> = {},
): void {
  if (!(err instanceof ApiError)) throw err; // a real bug: let the error boundary show it
  const unplaced: string[] = [];
  for (const fe of err.fieldErrors) {
    const apiField = fe.path.replace(/^body\./, '');
    const field = fieldMap[apiField] ?? apiField;
    if (fields.includes(field)) setError(field as Path<T>, { message: fe.message });
    else unplaced.push(fe.message);
  }
  if (err.fieldErrors.length === 0 || unplaced.length > 0) {
    const base =
      err.code === 'NETWORK_ERROR' ? 'Cannot reach the server.' : (err.detail ?? err.message);
    const reference = err.status >= 500 && err.requestId ? ` (ref ${err.requestId})` : '';
    setError('root' as Path<T>, {
      message: [base + reference, ...unplaced.filter((m) => m !== base)].join(' '),
    });
  }
}
