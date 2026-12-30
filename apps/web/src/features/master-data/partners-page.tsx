import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import type { z } from 'zod';
import { CreatePartnerSchema, PARTNER_TYPES, type Partner } from '@wms/shared';
import { ActiveBadge, Badge } from '../../components/ui/badge';
import { SelectField } from '../../components/ui/select-field';
import { TextField } from '../../components/ui/text-field';
import { applyApiError } from '../../lib/form-errors';
import { useSaveResource } from './api';
import { FixedField, FormFooter } from './form-footer';
import { ResourcePage } from './resource-page';

const FIELDS = [
  'type',
  'code',
  'name',
  'email',
  'phone',
  'addressLine1',
  'city',
  'postalCode',
  'country',
] as const;
const typeLabel = (t: string) => (t === 'SUPPLIER' ? 'Supplier' : 'Customer');
type FormIn = z.input<typeof CreatePartnerSchema>;
type FormOut = z.output<typeof CreatePartnerSchema>;

function PartnerForm({ record, onDone }: { record: Partner | undefined; onDone: () => void }) {
  const save = useSaveResource('partners');
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<FormIn, unknown, FormOut>({
    resolver: zodResolver(CreatePartnerSchema),
    defaultValues: {
      type: record?.type ?? 'SUPPLIER',
      code: record?.code ?? '',
      name: record?.name ?? '',
      email: record?.email ?? '',
      phone: record?.phone ?? '',
      addressLine1: record?.addressLine1 ?? '',
      city: record?.city ?? '',
      postalCode: record?.postalCode ?? '',
      country: record?.country ?? '',
    },
  });

  async function onSubmit(values: FormOut) {
    const { type: _type, code: _code, ...editable } = values;
    try {
      const saved = await save.mutateAsync(
        record
          ? { id: record.id, body: { version: record.version, ...editable } }
          : { body: values },
      );
      toast.success(`Partner ${saved.code} ${record ? 'saved' : 'created'}`);
      onDone();
    } catch (err) {
      applyApiError(err, setError, FIELDS);
    }
  }

  return (
    <form noValidate onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      {record ? (
        <div className="grid grid-cols-2 gap-4">
          <FixedField label="Type" value={typeLabel(record.type)} />
          <FixedField label="Code" value={record.code} />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4">
          <SelectField
            label="Type"
            options={PARTNER_TYPES.map((t) => ({ value: t, label: typeLabel(t) }))}
            error={errors.type?.message}
            {...register('type')}
          />
          <TextField
            label="Code"
            hint="e.g. ACME-TOOLS"
            error={errors.code?.message}
            {...register('code')}
          />
        </div>
      )}
      <TextField label="Company name" error={errors.name?.message} {...register('name')} />
      <div className="grid grid-cols-2 gap-4">
        <TextField
          label="Email"
          type="email"
          error={errors.email?.message}
          {...register('email')}
        />
        <TextField label="Phone" error={errors.phone?.message} {...register('phone')} />
      </div>
      <TextField
        label="Address"
        error={errors.addressLine1?.message}
        {...register('addressLine1')}
      />
      <div className="grid grid-cols-3 gap-4">
        <TextField label="City" error={errors.city?.message} {...register('city')} />
        <TextField
          label="Postal code"
          error={errors.postalCode?.message}
          {...register('postalCode')}
        />
        <TextField
          label="Country"
          hint="2 letters, e.g. IN"
          error={errors.country?.message}
          {...register('country')}
        />
      </div>
      <FormFooter
        rootError={errors.root?.message}
        isSubmitting={isSubmitting}
        onCancel={onDone}
        isEdit={Boolean(record)}
      />
    </form>
  );
}

export function PartnersPage() {
  const [type, setType] = useState('');
  return (
    <ResourcePage
      resource="partners"
      title="Partners"
      singular="Partner"
      description="Suppliers who ship to you and customers you ship to."
      codeOf={(p) => p.code}
      extraParams={{ type: type || undefined }}
      extraFilters={
        <select
          aria-label="Type"
          value={type}
          onChange={(e) => setType(e.target.value)}
          className="rounded-lg border-0 bg-white py-2 pr-8 pl-3 text-sm shadow-sm ring-1 ring-slate-300 ring-inset"
        >
          <option value="">Suppliers and customers</option>
          <option value="SUPPLIER">Suppliers</option>
          <option value="CUSTOMER">Customers</option>
        </select>
      }
      columns={[
        { header: 'Code', cell: (p) => <span className="font-mono font-medium">{p.code}</span> },
        { header: 'Name', cell: (p) => p.name },
        {
          header: 'Type',
          cell: (p) => (
            <Badge tone={p.type === 'SUPPLIER' ? 'blue' : 'amber'}>{typeLabel(p.type)}</Badge>
          ),
        },
        {
          header: 'Contact',
          cell: (p) => (
            <span className="text-xs text-slate-600">
              {[p.email, p.phone].filter(Boolean).join(' · ') || '—'}
            </span>
          ),
        },
        { header: 'City', cell: (p) => [p.city, p.country].filter(Boolean).join(', ') || '—' },
        { header: 'Status', cell: (p) => <ActiveBadge active={p.isActive} /> },
      ]}
      renderForm={(props) => <PartnerForm {...props} />}
    />
  );
}
