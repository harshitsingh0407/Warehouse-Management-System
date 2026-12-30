import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import type { z } from 'zod';
import { CreateWarehouseSchema, type Warehouse } from '@wms/shared';
import { ActiveBadge } from '../../components/ui/badge';
import { TextField } from '../../components/ui/text-field';
import { applyApiError } from '../../lib/form-errors';
import { useSaveResource } from './api';
import { FixedField, FormFooter } from './form-footer';
import { ResourcePage } from './resource-page';

const FIELDS = ['code', 'name', 'timezone'] as const;
const TIME_ZONES =
  typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];

/**
 * Create and edit share one form validated by the SHARED CreateWarehouseSchema (the code is
 * fixed after creation). On edit the body is { version, name, timezone }: the API compares
 * `version` to detect a concurrent change (409 STALE_VERSION, ADR-0013).
 */
function WarehouseForm({ record, onDone }: { record: Warehouse | undefined; onDone: () => void }) {
  const save = useSaveResource('warehouses');
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<
    z.input<typeof CreateWarehouseSchema>,
    unknown,
    z.output<typeof CreateWarehouseSchema>
  >({
    resolver: zodResolver(CreateWarehouseSchema),
    defaultValues: record
      ? { code: record.code, name: record.name, timezone: record.timezone }
      : { code: '', name: '', timezone: 'Asia/Kolkata' },
  });

  async function onSubmit(values: z.output<typeof CreateWarehouseSchema>) {
    try {
      const saved = await save.mutateAsync(
        record
          ? {
              id: record.id,
              body: { version: record.version, name: values.name, timezone: values.timezone },
            }
          : { body: values },
      );
      toast.success(`Warehouse ${saved.code} ${record ? 'saved' : 'created'}`);
      onDone();
    } catch (err) {
      applyApiError(err, setError, FIELDS);
    }
  }

  return (
    <form noValidate onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      {record ? (
        <FixedField
          label="Code"
          value={record.code}
          hint="Codes are printed on labels, so they can't change."
        />
      ) : (
        <TextField
          label="Code"
          autoFocus
          hint="e.g. MAIN — letters, digits, - _ ."
          error={errors.code?.message}
          {...register('code')}
        />
      )}
      <TextField label="Name" error={errors.name?.message} {...register('name')} />
      <TextField
        label="Time zone"
        list="time-zones"
        hint="IANA name; daily reports use the site's local time."
        error={errors.timezone?.message}
        {...register('timezone')}
      />
      <datalist id="time-zones">
        {TIME_ZONES.map((tz) => (
          <option key={tz} value={tz} />
        ))}
      </datalist>
      <FormFooter
        rootError={errors.root?.message}
        isSubmitting={isSubmitting}
        onCancel={onDone}
        isEdit={Boolean(record)}
      />
    </form>
  );
}

export function WarehousesPage() {
  return (
    <ResourcePage
      resource="warehouses"
      title="Warehouses"
      singular="Warehouse"
      description="Sites you operate. Every location, stock record and order belongs to one."
      codeOf={(w) => w.code}
      columns={[
        { header: 'Code', cell: (w) => <span className="font-mono font-medium">{w.code}</span> },
        { header: 'Name', cell: (w) => w.name },
        { header: 'Time zone', cell: (w) => <span className="text-slate-600">{w.timezone}</span> },
        { header: 'Status', cell: (w) => <ActiveBadge active={w.isActive} /> },
      ]}
      renderForm={(props) => <WarehouseForm {...props} />}
    />
  );
}
