import { useQueryClient } from '@tanstack/react-query';
import { Download, FileUp } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  IMPORT_COLUMNS,
  IMPORT_MAX_ROWS,
  type ImportReport,
  type ImportResource,
} from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { ApiError } from '../../lib/api-client';
import { masterDataKeys, runImport } from './api';

const MAX_BYTES = 2 * 1024 * 1024; // the API's limit; checked here too for a friendlier message

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Template built from the SHARED column list: the same definition the API parses with. */
function downloadTemplate(resource: ImportResource) {
  const columns = IMPORT_COLUMNS[resource];
  const csv = `${columns.map((c) => c.name).join(',')}\r\n${columns.map((c) => csvCell(c.example)).join(',')}\r\n`;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = Object.assign(document.createElement('a'), {
    href: url,
    download: `${resource}-template.csv`,
  });
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Two-step CSV import:
 *   1. Choose a file → POST /imports/:resource?dryRun=true → the report shows what WOULD be
 *      created/updated and every row error (nothing is saved).
 *   2. If the preview is clean → "Import" → same request with dryRun=false → saved in one
 *      transaction (all rows or none).
 */
export function ImportDialog({
  resource,
  onClose,
}: {
  resource: ImportResource;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [preview, setPreview] = useState<ImportReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function describe(err: unknown): string {
    if (!(err instanceof ApiError)) throw err;
    const details = err.fieldErrors.map((e) => e.message);
    return [err.detail ?? err.message, ...details].join(' ');
  }

  async function choose(selected: File | undefined) {
    setPreview(null);
    setError(null);
    setFile(null);
    if (!selected) return;
    if (selected.size > MAX_BYTES) {
      setError('The file is larger than 2 MB. Split it into smaller files.');
      return;
    }
    const text = await selected.text();
    setFile({ name: selected.name, text });
    setBusy(true);
    try {
      setPreview(await runImport(resource, text, true));
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  }

  async function commit() {
    if (!file) return;
    setBusy(true);
    try {
      const report = await runImport(resource, file.text, false);
      await queryClient.invalidateQueries({ queryKey: masterDataKeys.all });
      toast.success(
        `Imported ${resource}: ${report.created} created, ${report.updated} updated, ${report.unchanged} unchanged`,
      );
      onClose();
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  }

  const clean = preview !== null && preview.errors.length === 0;
  const changes = preview ? preview.created + preview.updated : 0;

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Import ${resource} from CSV`}
      description={`Rows are matched by code: new codes are created, existing ones updated. Up to ${IMPORT_MAX_ROWS} rows, 2 MB.`}
      className="max-w-2xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 focus-within:outline-2 focus-within:outline-blue-600">
            <FileUp className="size-4" /> Choose CSV file
            <input
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              onChange={(e) => void choose(e.target.files?.[0])}
            />
          </label>
          <Button variant="link" size="sm" onClick={() => downloadTemplate(resource)}>
            <Download /> Download template
          </Button>
          {file && <span className="text-sm text-slate-600">{file.name}</span>}
        </div>

        <p className="text-xs text-slate-500">
          Columns:{' '}
          {IMPORT_COLUMNS[resource].map((c) => (c.required ? `${c.name}*` : c.name)).join(', ')} (*
          required)
        </p>

        {busy && <p className="text-sm text-slate-500">Checking…</p>}
        {error && <Alert>{error}</Alert>}

        {preview && (
          <div className="space-y-3">
            <Alert tone={clean ? 'success' : 'warning'}>
              {clean
                ? `Preview: ${preview.totalRows} rows — ${preview.created} to create, ${preview.updated} to update, ${preview.unchanged} unchanged. Nothing has been saved yet.`
                : `${preview.errors.length} problem(s) found in ${preview.totalRows} rows. Fix the file and choose it again; nothing was saved.`}
            </Alert>
            {preview.errors.length > 0 && (
              <div className="max-h-64 overflow-y-auto rounded-md border border-slate-200">
                <table className="w-full text-left text-sm">
                  <thead className="sticky top-0 bg-slate-50 text-xs text-slate-600 uppercase">
                    <tr>
                      <th className="px-3 py-1.5">Line</th>
                      <th className="px-3 py-1.5">Column</th>
                      <th className="px-3 py-1.5">Problem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.errors.map((e, i) => (
                      <tr key={`${e.line}-${i}`} className="border-t border-slate-100">
                        <td className="px-3 py-1.5 font-mono">{e.line}</td>
                        <td className="px-3 py-1.5 font-mono">{e.field ?? '—'}</td>
                        <td className="px-3 py-1.5">{e.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!clean || busy} onClick={() => void commit()}>
            {changes > 0 ? `Import ${changes} change(s)` : 'Import'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
