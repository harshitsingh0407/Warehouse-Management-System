import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { CreateItemSchema, type Item } from '@wms/shared';
import { ActiveBadge } from '../../components/ui/badge';
import { SelectField } from '../../components/ui/select-field';
import { TextField } from '../../components/ui/text-field';
import { applyApiError } from '../../lib/form-errors';
import { useResourceList, useSaveResource } from './api';
import { FixedField, FormFooter } from './form-footer';
import { ResourcePage } from './resource-page';

/**
 * The form shows barcodes as ONE text box ("8901234567890, SUP-77"); the shared schema wants
 * an array. `preprocess` splits the text, then the shared rules (format, max 10, unique) run.
 */
const ItemFormSchema = CreateItemSchema.extend({
  barcodes: z.preprocess(
    (v) =>
      typeof v === 'string'
        ? v
            .split(/[\s,|]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        : v,
    CreateItemSchema.shape.barcodes,
  ),
});
type FormIn = z.input<typeof ItemFormSchema>;
type FormOut = z.output<typeof ItemFormSchema>;

const FIELDS = ['sku', 'name', 'description', 'homeLocationId', 'barcodes'] as const;
const emptyToNull = (v: unknown) => (v === '' ? null : v);

function ItemForm({ record, onDone }: { record: Item | undefined; onDone: () => void }) {
  const save = useSaveResource('items');
  const bins = useResourceList('locations', {
    kind: 'BIN',
    type: 'STORAGE',
    isActive: true,
    limit: 100,
  });
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<FormIn, unknown, FormOut>({
    resolver: zodResolver(ItemFormSchema),
    defaultValues: record
      ? {
          sku: record.sku,
          name: record.name,
          description: record.description ?? '',
          homeLocationId: record.homeLocation?.id ?? null,
          barcodes: record.barcodes.join(', '),
        }
      : { sku: '', name: '', description: '', homeLocationId: null, barcodes: '' },
  });

  async function onSubmit(values: FormOut) {
    const { sku: _sku, uom: _uom, ...editable } = values;
    try {
      const saved = await save.mutateAsync(
        record
          ? { id: record.id, body: { version: record.version, ...editable } }
          : { body: values },
      );
      toast.success(`Item ${saved.sku} ${record ? 'saved' : 'created'}`);
      onDone();
    } catch (err) {
      applyApiError(err, setError, FIELDS);
    }
  }

  return (
    <form noValidate onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      {record ? (
        <FixedField label="SKU" value={record.sku} />
      ) : (
        <TextField
          label="SKU"
          autoFocus
          hint="e.g. SKU-100"
          error={errors.sku?.message}
          {...register('sku')}
        />
      )}
      <TextField label="Name" error={errors.name?.message} {...register('name')} />
      <TextField
        label="Description (optional)"
        error={errors.description?.message}
        {...register('description')}
      />
      <SelectField
        label="Home bin (optional)"
        placeholder="— none —"
        options={(bins.data?.data ?? []).map((b) => ({
          value: b.id,
          label: `${b.warehouseCode} · ${b.code}`,
        }))}
        hint="Putaway suggests this bin first."
        error={errors.homeLocationId?.message}
        {...register('homeLocationId', { setValueAs: emptyToNull })}
      />
      <TextField
        label="Barcodes (optional)"
        hint="EAN/UPC or supplier codes, separated by commas. Each barcode identifies one item."
        error={errors.barcodes?.message}
        {...register('barcodes')}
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

export function ItemsPage() {
  return (
    <ResourcePage
      resource="items"
      title="Items"
      singular="Item"
      description="Products you store. Search also matches barcodes, so you can paste a scanned code."
      codeOf={(i) => i.sku}
      columns={[
        { header: 'SKU', cell: (i) => <span className="font-mono font-medium">{i.sku}</span> },
        {
          header: 'Name',
          cell: (i) => (
            <div>
              <div>{i.name}</div>
              {i.description && <div className="text-xs text-slate-500">{i.description}</div>}
            </div>
          ),
        },
        {
          header: 'Home bin',
          cell: (i) =>
            i.homeLocation ? (
              <span className="font-mono text-xs">
                {i.homeLocation.warehouseCode} · {i.homeLocation.code}
              </span>
            ) : (
              '—'
            ),
        },
        {
          header: 'Barcodes',
          cell: (i) => (
            <span className="font-mono text-xs text-slate-600">{i.barcodes.join(', ') || '—'}</span>
          ),
        },
        { header: 'Status', cell: (i) => <ActiveBadge active={i.isActive} /> },
      ]}
      renderForm={(props) => <ItemForm {...props} />}
    />
  );
}
