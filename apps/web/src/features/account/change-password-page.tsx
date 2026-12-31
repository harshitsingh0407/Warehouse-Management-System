import { zodResolver } from '@hookform/resolvers/zod';
import { CheckCircle2, Circle, Eye, EyeOff, KeyRound, LogOut } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { z } from 'zod';
import {
  ChangePasswordRequestSchema,
  checkPasswordRules,
  ErrorCode,
  passwordProblem,
} from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { PageHeader } from '../../components/ui/page-header';
import { TextField } from '../../components/ui/text-field';
import { ApiError } from '../../lib/api-client';
import { applyApiError } from '../../lib/form-errors';
import { cn } from '../../lib/utils';
import { landingPath, safeReturnTo } from '../auth/return-to';
import { changePassword, useAuth } from '../auth/use-auth';

const FIELDS = ['currentPassword', 'newPassword', 'confirmPassword'] as const;

/**
 * The form schema = the SHARED change-password schema (the API's own rules) + two checks that
 * need the browser: the typo guard ("confirm" must match) and "not your email name", which
 * needs to know who is signed in. The API repeats the email check itself.
 */
function formSchema(email: string) {
  return ChangePasswordRequestSchema.extend({ confirmPassword: z.string() }).superRefine(
    (v, ctx) => {
      const problem = passwordProblem(v.newPassword, { email });
      if (problem) ctx.addIssue({ code: 'custom', path: ['newPassword'], message: problem });
      if (v.newPassword && v.newPassword === v.currentPassword) {
        ctx.addIssue({
          code: 'custom',
          path: ['newPassword'],
          message: 'Choose a password different from your current one.',
        });
      }
      if (v.confirmPassword !== v.newPassword) {
        ctx.addIssue({
          code: 'custom',
          path: ['confirmPassword'],
          message: "The two new passwords don't match.",
        });
      }
    },
  );
}
type FormValues = z.infer<ReturnType<typeof formSchema>>;

/**
 * /account/password — two situations, one form (ADR-0032):
 *
 *  1. FORCED: the person signed in with a temporary password (from `pnpm org:create` or from
 *     their admin). RequireAuth sends them here and nowhere else; the API refuses every other
 *     call until this succeeds. Heading: "Set your new password".
 *  2. VOLUNTARY: from My account → Change password, any time.
 *
 * Data flow: form → zod (shared policy) → POST /auth/change-password → the server ends every
 * old session and returns a new one → session store → continue where they were going.
 */
export function ChangePasswordPage() {
  const { session, signOut } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [show, setShow] = useState(false);
  const email = session?.user.email ?? '';
  const forced = session?.mustChangePassword ?? false;
  const resolver = useMemo(() => zodResolver(formSchema(email)), [email]);

  const {
    register,
    handleSubmit,
    setError,
    control,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver,
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
  });
  const newPassword = useWatch({ control, name: 'newPassword' });
  const rules = checkPasswordRules(newPassword, { email }).filter((r) => r.id !== 'max-length');

  if (!session) return null; // RequireAuth guarantees a session

  async function onSubmit({ currentPassword, newPassword: next }: FormValues) {
    try {
      await changePassword({ currentPassword, newPassword: next });
      toast.success(
        forced ? 'Password set. Welcome!' : 'Password changed. Other devices were signed out.',
      );
      const returnTo = params.get('returnTo');
      void navigate(
        forced ? landingPath(returnTo, session?.role) : safeReturnTo(returnTo ?? '/account'),
        { replace: true },
      );
    } catch (err) {
      if (err instanceof ApiError && err.code === ErrorCode.RATE_LIMITED) {
        setError('root', { message: err.detail ?? 'Too many attempts. Try again later.' });
        return;
      }
      applyApiError(err, setError, FIELDS);
    }
  }

  async function handleSignOut() {
    await signOut();
    void navigate('/login', { replace: true });
  }

  const type = show ? 'text' : 'password';

  return (
    <section className="mx-auto max-w-lg space-y-6">
      <PageHeader
        title={forced ? 'Set your new password' : 'Change password'}
        description={
          forced
            ? `Welcome, ${session.user.displayName}. You signed in with a temporary password. Choose your own password to continue.`
            : 'Choose a new password. You stay signed in here; other devices will be signed out.'
        }
        {...(forced ? {} : { back: { to: '/account', label: 'My account' } })}
      />

      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        {forced && (
          <Alert tone="info" className="mb-5 flex items-start gap-2">
            <KeyRound className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              Your temporary password was shared with you by your administrator. Only you should
              know the new one.
            </span>
          </Alert>
        )}
        {errors.root?.message && <Alert className="mb-5">{errors.root.message}</Alert>}

        <form noValidate onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          {/* Hidden username field: lets password managers save the new password correctly. */}
          <input type="email" autoComplete="username" value={email} readOnly hidden />
          <TextField
            label={forced ? 'Temporary password' : 'Current password'}
            type={type}
            autoComplete="current-password"
            autoFocus
            error={errors.currentPassword?.message}
            {...register('currentPassword')}
          />
          <TextField
            label="New password"
            type={type}
            autoComplete="new-password"
            error={errors.newPassword?.message}
            {...register('newPassword')}
          />

          <ul id="password-rules" aria-label="Password rules" className="space-y-1.5 text-sm">
            {rules.map((rule) => {
              const met = rule.ok && newPassword.length > 0;
              return (
                <li
                  key={rule.id}
                  className={cn(
                    'flex items-center gap-2',
                    met ? 'text-emerald-700' : 'text-slate-600',
                  )}
                >
                  {met ? (
                    <CheckCircle2 className="size-4 shrink-0" aria-hidden />
                  ) : (
                    <Circle className="size-4 shrink-0 text-slate-400" aria-hidden />
                  )}
                  <span className="sr-only">{met ? 'Met: ' : 'Not met yet: '}</span>
                  {rule.label}
                </li>
              );
            })}
          </ul>

          <TextField
            label="Confirm new password"
            type={type}
            autoComplete="new-password"
            error={errors.confirmPassword?.message}
            {...register('confirmPassword')}
          />

          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={show}
              onChange={(e) => setShow(e.target.checked)}
              className="size-4 rounded border-slate-300 accent-blue-600"
            />
            {show ? (
              <EyeOff className="size-4" aria-hidden />
            ) : (
              <Eye className="size-4" aria-hidden />
            )}
            Show passwords
          </label>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            {forced ? (
              <Button variant="secondary" onClick={() => void handleSignOut()}>
                <LogOut aria-hidden /> Sign out
              </Button>
            ) : (
              <span />
            )}
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? 'Saving…' : forced ? 'Set password and continue' : 'Change password'}
            </Button>
          </div>
        </form>
      </div>
      <p className="text-center text-xs text-slate-500">
        Tip: a few unrelated words make a strong password that is easy to remember, for example
        “four tired forklifts at dawn”.
      </p>
    </section>
  );
}
