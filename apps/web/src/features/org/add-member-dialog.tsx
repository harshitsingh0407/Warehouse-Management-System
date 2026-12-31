import { zodResolver } from '@hookform/resolvers/zod';
import { useForm, useWatch } from 'react-hook-form';
import { CreateMemberRequestSchema, Role, type CreateMemberRequest } from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { Dialog } from '../../components/ui/dialog';
import { SelectField } from '../../components/ui/select-field';
import { TextField } from '../../components/ui/text-field';
import { applyApiError } from '../../lib/form-errors';
import { ROLE_INFO, ROLE_ORDER } from '../account/permission-catalog';
import { useCreateMember } from './members-api';
import type { TemporaryPasswordInfo } from './temp-password-dialog';

const FIELDS = ['email', 'displayName', 'role'] as const;

/** Least to most access, like the role ladder on My account. */
const ROLE_OPTIONS = ROLE_ORDER.map((role) => ({
  value: role,
  label: ROLE_INFO[role].label,
}));

/**
 * Add member (admin only, ADR-0032). Data flow:
 *   form → zodResolver(CreateMemberRequestSchema)  ← the SAME schema the API validates with
 *     → POST /org/members → server generates the password, stores only its hash
 *     ← { member, temporaryPassword } → the one-time password dialog
 * An email that already has an account comes back as 409 EMAIL_TAKEN pointing at the email
 * field, so the message appears right under it.
 */
export function AddMemberDialog({
  open,
  onOpenChange,
  organizationCode,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  organizationCode: string;
  onCreated: (info: TemporaryPasswordInfo) => void;
}) {
  const create = useCreateMember();
  const {
    register,
    handleSubmit,
    setError,
    reset,
    control,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(CreateMemberRequestSchema),
    defaultValues: { email: '', displayName: '', role: Role.OPERATOR },
  });
  const role = useWatch({ control, name: 'role' });

  function close() {
    reset();
    create.reset();
    onOpenChange(false);
  }

  async function onSubmit(values: CreateMemberRequest) {
    try {
      const result = await create.mutateAsync(values);
      // Hand the password to the one-time dialog, then drop it from the mutation's memory.
      onCreated({
        reason: 'created',
        displayName: result.member.displayName,
        email: result.member.email,
        organizationCode,
        temporaryPassword: result.temporaryPassword,
      });
      close();
    } catch (err) {
      applyApiError(err, setError, FIELDS);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      title="Add member"
      description="They get a temporary password to share with them, and set their own at first sign-in."
    >
      {errors.root?.message && <Alert className="mb-4">{errors.root.message}</Alert>}
      <form noValidate onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        <TextField
          label="Full name"
          autoComplete="off"
          autoFocus
          error={errors.displayName?.message}
          {...register('displayName')}
        />
        <TextField
          label="Email"
          type="email"
          autoComplete="off"
          hint="They sign in with this email. It must not be registered already."
          error={errors.email?.message}
          {...register('email')}
        />
        <SelectField
          label="Role"
          options={ROLE_OPTIONS}
          hint={ROLE_INFO[role].description}
          error={errors.role?.message}
          {...register('role')}
        />
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Adding…' : 'Add member'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
