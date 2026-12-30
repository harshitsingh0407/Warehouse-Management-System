import { Pencil, Plus, Power, Search, Upload } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { ErrorCode, Permission, type ImportResource } from '@wms/shared';
import { ErrorPanel } from '../../components/ui/error-panel';
import { Button } from '../../components/ui/button';
import { DataTable, Pager, type Column } from '../../components/ui/data-table';
import { Dialog } from '../../components/ui/dialog';
import { PageHeader } from '../../components/ui/page-header';
import { ApiError } from '../../lib/api-client';
import { useAuth } from '../auth/use-auth';
import {
  useResourceList,
  useSaveResource,
  type ListParams,
  type RecordOf,
  type Resource,
} from './api';
import { ImportDialog } from './import-dialog';
import { useListState, type StatusFilter } from './use-list-state';

type Base = { id: string; isActive: boolean; version: number };

/**
 * Everything a master-data list page has in common: header with "New" and "Import", search,
 * status filter, server-paginated table, row actions (edit, activate/deactivate) and the
 * dialogs. Each entity page supplies only its columns, its form and any extra filters.
 */
export function ResourcePage<R extends Resource>({
  resource,
  title,
  description,
  singular,
  columns,
  codeOf,
  extraParams = {},
  extraFilters,
  renderForm,
}: {
  resource: R;
  title: string;
  description: string;
  singular: string;
  columns: Column<RecordOf<R>>[];
  codeOf: (row: RecordOf<R>) => string;
  extraParams?: ListParams;
  extraFilters?: ReactNode;
  renderForm: (props: { record: RecordOf<R> | undefined; onDone: () => void }) => ReactNode;
}) {
  const { can } = useAuth();
  const canManage = can(Permission.MASTER_DATA_MANAGE);
  const list = useListState(JSON.stringify(extraParams));
  const query = useResourceList(resource, { ...list.params, ...extraParams, limit: 25 });
  const save = useSaveResource(resource);

  const [editing, setEditing] = useState<{ record: RecordOf<R> | undefined } | null>(null);
  const [confirming, setConfirming] = useState<RecordOf<R> | null>(null);
  const [importing, setImporting] = useState(false);

  async function toggleActive(row: RecordOf<R> & Base) {
    try {
      await save.mutateAsync({
        id: row.id,
        body: { version: row.version, isActive: !row.isActive },
      });
      toast.success(`${codeOf(row)} ${row.isActive ? 'deactivated' : 'activated'}`);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      toast.error(
        err.code === ErrorCode.STALE_VERSION
          ? 'Someone else changed this record. The list has been refreshed; try again.'
          : (err.detail ?? err.message),
      );
    } finally {
      setConfirming(null);
    }
  }

  const actionColumn: Column<RecordOf<R>> = {
    header: 'Actions',
    className: 'w-px whitespace-nowrap text-right',
    cell: (row) => (
      <div className="flex justify-end gap-1">
        <Button variant="secondary" size="sm" onClick={() => setEditing({ record: row })}>
          <Pencil /> Edit
        </Button>
        <Button variant="secondary" size="sm" onClick={() => setConfirming(row)}>
          <Power /> {(row as Base).isActive ? 'Deactivate' : 'Activate'}
        </Button>
      </div>
    ),
  };

  const confirmRow = confirming as (RecordOf<R> & Base) | null;

  return (
    <section>
      <PageHeader
        title={title}
        description={description}
        actions={
          canManage && (
            <>
              <Button variant="secondary" onClick={() => setImporting(true)}>
                <Upload /> Import CSV
              </Button>
              <Button onClick={() => setEditing({ record: undefined })}>
                <Plus /> New {singular.toLowerCase()}
              </Button>
            </>
          )
        }
      />

      <div className="mt-6 flex flex-wrap items-end gap-3">
        <label className="relative block min-w-60 flex-1">
          <span className="sr-only">Search</span>
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
          <input
            type="search"
            value={list.search}
            onChange={(e) => list.setSearch(e.target.value)}
            placeholder="Search code or name…"
            className="block w-full rounded-lg border-0 bg-white py-2 pr-3 pl-9 text-sm shadow-sm ring-1 ring-slate-300 ring-inset focus:ring-2 focus:ring-blue-600 focus:outline-none"
          />
        </label>
        {extraFilters}
        <label className="text-sm">
          <span className="sr-only">Status</span>
          <select
            value={list.status}
            onChange={(e) => list.setStatus(e.target.value as StatusFilter)}
            className="rounded-lg border-0 bg-white py-2 pr-8 pl-3 text-sm shadow-sm ring-1 ring-slate-300 ring-inset"
          >
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="all">All</option>
          </select>
        </label>
      </div>

      {query.error && (
        <ErrorPanel
          className="mt-4"
          error={query.error}
          what="this list"
          onRetry={() => void query.refetch()}
          isRetrying={query.isFetching}
        />
      )}

      <div className="mt-4">
        <DataTable
          caption={title}
          columns={canManage ? [...columns, actionColumn] : columns}
          rows={query.data?.data}
          rowKey={(r) => (r as Base).id}
          isLoading={query.isFetching}
          empty={list.params.q ? 'No match for this search.' : `No ${title.toLowerCase()} yet.`}
        />
        <Pager
          page={list.page}
          hasPrevious={list.hasPrevious}
          hasNext={Boolean(query.data?.page.nextCursor)}
          onPrevious={list.previous}
          onNext={() => {
            const cursor = query.data?.page.nextCursor;
            if (cursor) list.next(cursor);
          }}
        />
      </div>

      <Dialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        title={
          editing?.record
            ? `Edit ${singular.toLowerCase()} ${codeOf(editing.record)}`
            : `New ${singular.toLowerCase()}`
        }
      >
        {editing && renderForm({ record: editing.record, onDone: () => setEditing(null) })}
      </Dialog>

      <Dialog
        open={confirmRow !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={
          confirmRow?.isActive
            ? `Deactivate ${codeOf(confirmRow)}?`
            : `Activate ${confirmRow ? codeOf(confirmRow) : ''}?`
        }
        description={
          confirmRow?.isActive
            ? 'It stays in history and reports but can no longer be chosen for new work. You can reactivate it later.'
            : 'It becomes available for new work again.'
        }
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirming(null)}>
            Cancel
          </Button>
          <Button
            variant={confirmRow?.isActive ? 'danger' : 'primary'}
            disabled={save.isPending}
            onClick={() => confirmRow && void toggleActive(confirmRow)}
          >
            {confirmRow?.isActive ? 'Deactivate' : 'Activate'}
          </Button>
        </div>
      </Dialog>

      {importing && (
        <ImportDialog resource={resource as ImportResource} onClose={() => setImporting(false)} />
      )}
    </section>
  );
}
