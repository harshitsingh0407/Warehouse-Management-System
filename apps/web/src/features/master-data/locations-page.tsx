import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import type { z } from 'zod';
import {
  CreateLocationSchema,
  LOCATION_KINDS,
  LOCATION_TYPES,
  type Location,
  type LocationKind,
} from '@wms/shared';
import { ActiveBadge, Badge } from '../../components/ui/badge';
import { SelectField } from '../../components/ui/select-field';
import { TextField } from '../../components/ui/text-field';
import { applyApiError } from '../../lib/form-errors';
import { useResourceList, useSaveResource } from './api';
import { FixedField, FormFooter } from './form-footer';
import { ResourcePage } from './resource-page';

const FIELDS = ['warehouseId', 'parentId', 'code', 'name', 'kind', 'type'] as const;
const label = (v: string) => v.charAt(0) + v.slice(1).toLowerCase();
const kindOptions = LOCATION_KINDS.map((k) => ({ value: k, label: label(k) }));
const typeOptions = LOCATION_TYPES.map((t) => ({ value: t, label: label(t) }));
const emptyToNull = (v: unknown) => (v === '' ? null : v);

type FormIn = z.input<typeof CreateLocationSchema>;
type FormOut = z.output<typeof CreateLocationSchema>;

/**
 * Structure (warehouse, parent, kind, code) is chosen once, at creation: labels and paths
 * depend on it. Afterwards only name, type and active status change.
 * Parent choices are limited to locations ABOVE the chosen kind (zone > aisle > rack > level >
 * bin); the API enforces the same rule (422 INVALID_HIERARCHY).
 */
function LocationForm({ record, onDone }: { record: Location | undefined; onDone: () => void }) {
  const save = useSaveResource('locations');
  const warehouses = useResourceList('warehouses', { isActive: true, limit: 100 });
  const {
    register,
    handleSubmit,
    setError,
    control,
    formState: { errors, isSubmitting },
  } = useForm<FormIn, unknown, FormOut>({
    resolver: zodResolver(CreateLocationSchema),
    defaultValues: record
      ? {
          warehouseId: record.warehouseId,
          parentId: record.parentId,
          code: record.code,
          name: record.name ?? '',
          kind: record.kind,
          type: record.type,
        }
      : { warehouseId: '', parentId: null, code: '', name: '', kind: 'BIN', type: 'STORAGE' },
  });

  // useWatch (not watch()) re-renders this form when these two fields change, and is safe with
  // the React Compiler's automatic memoization.
  const warehouseId = useWatch({ control, name: 'warehouseId' });
  const kind = useWatch({ control, name: 'kind' }) as LocationKind;
  // Simple list for the demo (≤ 100 parents). At scale this becomes a typeahead on /lookup.
  const parents = useResourceList(
    'locations',
    { warehouseId, isActive: true, limit: 100 },
    { enabled: !record && Boolean(warehouseId) },
  );
  const parentOptions = (parents.data?.data ?? [])
    .filter((p) => LOCATION_KINDS.indexOf(p.kind) < LOCATION_KINDS.indexOf(kind))
    .map((p) => ({ value: p.id, label: `${p.path} (${label(p.kind)})` }));

  async function onSubmit(values: FormOut) {
    try {
      const saved = await save.mutateAsync(
        record
          ? {
              id: record.id,
              body: { version: record.version, name: values.name, type: values.type },
            }
          : { body: values },
      );
      toast.success(`Location ${saved.code} ${record ? 'saved' : 'created'}`);
      onDone();
    } catch (err) {
      applyApiError(err, setError, FIELDS);
    }
  }

  return (
    <form noValidate onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      {record ? (
        <div className="grid grid-cols-2 gap-4">
          <FixedField label="Warehouse" value={record.warehouseCode} />
          <FixedField label="Kind" value={label(record.kind)} />
          <FixedField label="Code" value={record.code} />
          <FixedField label="Path" value={record.path} />
        </div>
      ) : (
        <>
          <SelectField
            label="Warehouse"
            placeholder="Choose…"
            options={(warehouses.data?.data ?? []).map((w) => ({
              value: w.id,
              label: `${w.code} · ${w.name}`,
            }))}
            error={errors.warehouseId?.message}
            {...register('warehouseId')}
          />
          <div className="grid grid-cols-2 gap-4">
            <SelectField
              label="Kind"
              options={kindOptions}
              error={errors.kind?.message}
              {...register('kind')}
            />
            <TextField
              label="Code"
              hint="e.g. A-01-02"
              error={errors.code?.message}
              {...register('code')}
            />
          </div>
          <SelectField
            label="Parent"
            placeholder="— none (top level) —"
            options={parentOptions}
            hint={
              warehouseId
                ? 'Only levels above the chosen kind are listed.'
                : 'Choose a warehouse first.'
            }
            error={errors.parentId?.message}
            {...register('parentId', { setValueAs: emptyToNull })}
          />
        </>
      )}
      <TextField label="Name (optional)" error={errors.name?.message} {...register('name')} />
      <SelectField
        label="Type"
        options={typeOptions}
        hint="What the location is for: receiving, storage, staging, shipping or quarantine."
        error={errors.type?.message}
        {...register('type')}
      />
      <FormFooter
        rootError={errors.root?.message}
        isSubmitting={isSubmitting}
        onCancel={onDone}
        isEdit={Boolean(record)}
      />
    </form>
  );
}

export function LocationsPage() {
  const warehouses = useResourceList('warehouses', { limit: 100 });
  const [warehouseId, setWarehouseId] = useState('');
  const [kind, setKind] = useState('');

  return (
    <ResourcePage
      resource="locations"
      title="Locations"
      singular="Location"
      description="The warehouse layout: zones, aisles, racks, levels and bins. Only bins hold stock."
      codeOf={(l) => l.code}
      extraParams={{ warehouseId: warehouseId || undefined, kind: kind || undefined }}
      extraFilters={
        <>
          <select
            aria-label="Warehouse"
            value={warehouseId}
            onChange={(e) => setWarehouseId(e.target.value)}
            className="rounded-lg border-0 bg-white py-2 pr-8 pl-3 text-sm shadow-sm ring-1 ring-slate-300 ring-inset"
          >
            <option value="">All warehouses</option>
            {warehouses.data?.data.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code}
              </option>
            ))}
          </select>
          <select
            aria-label="Kind"
            value={kind}
            onChange={(e) => setKind(e.target.value)}
            className="rounded-lg border-0 bg-white py-2 pr-8 pl-3 text-sm shadow-sm ring-1 ring-slate-300 ring-inset"
          >
            <option value="">All kinds</option>
            {kindOptions.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
        </>
      }
      columns={[
        { header: 'Code', cell: (l) => <span className="font-mono font-medium">{l.code}</span> },
        {
          header: 'Path',
          cell: (l) => (
            <span className="font-mono text-xs text-slate-600">
              {l.warehouseCode} / {l.path}
            </span>
          ),
        },
        { header: 'Kind', cell: (l) => label(l.kind) },
        {
          header: 'Type',
          cell: (l) => (
            <Badge
              tone={l.type === 'QUARANTINE' ? 'red' : l.type === 'STORAGE' ? 'neutral' : 'blue'}
            >
              {label(l.type)}
            </Badge>
          ),
        },
        { header: 'Name', cell: (l) => <span className="text-slate-600">{l.name ?? '—'}</span> },
        { header: 'Status', cell: (l) => <ActiveBadge active={l.isActive} /> },
      ]}
      renderForm={(props) => <LocationForm {...props} />}
    />
  );
}
