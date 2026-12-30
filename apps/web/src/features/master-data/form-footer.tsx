import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';

/** Form-level error + Cancel/Save, shared by every master-data form. */
export function FormFooter({
  rootError,
  isSubmitting,
  onCancel,
  isEdit,
}: {
  rootError: string | undefined;
  isSubmitting: boolean;
  onCancel: () => void;
  isEdit: boolean;
}) {
  return (
    <>
      {rootError && <Alert>{rootError}</Alert>}
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? 'Saving…' : isEdit ? 'Save changes' : 'Create'}
        </Button>
      </div>
    </>
  );
}

/** Read-only display of a field that can't change after creation. */
export function FixedField({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div>
      <span className="block text-sm font-medium text-slate-800">{label}</span>
      <span className="mt-1 block rounded-md bg-slate-50 px-3 py-2 font-mono text-sm text-slate-700">
        {value}
      </span>
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </div>
  );
}
