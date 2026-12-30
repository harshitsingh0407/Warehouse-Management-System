import { zodResolver } from '@hookform/resolvers/zod';
import { Warehouse } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { ErrorCode, LoginRequestSchema, type LoginRequest } from '@wms/shared';
import { Button } from '../../components/ui/button';
import { TextField } from '../../components/ui/text-field';
import { ApiError } from '../../lib/api-client';
import { sessionStore } from '../../lib/session-store';
import { landingPath } from './return-to';
import { useAuth } from './use-auth';

const FIELDS = ['email', 'password', 'organizationCode'] as const;
type Field = (typeof FIELDS)[number];

/**
 * Sign-in form. Data flow:
 *   input → React Hook Form state → zodResolver(LoginRequestSchema)  ← SAME schema the API uses
 *     → invalid: inline field errors, no request sent
 *     → valid: signIn() → POST /api/v1/auth/login → session store → navigate(returnTo)
 *     → server error (ApiError): mapped to a field or a form-level message by its stable `code`
 */
export function LoginPage() {
  const { state, signIn } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const returnTo = params.get('returnTo');
  const [needsOrganization, setNeedsOrganization] = useState(false);

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(LoginRequestSchema),
    defaultValues: { email: '', password: '' },
  });

  if (state.status === 'authenticated') {
    return <Navigate to={landingPath(returnTo, state.session.role)} replace />;
  }

  async function onSubmit(values: LoginRequest) {
    try {
      await signIn(values);
      const now = sessionStore.get();
      const role = now.status === 'authenticated' ? now.session.role : undefined;
      void navigate(landingPath(returnTo, role), { replace: true });
    } catch (err) {
      if (!(err instanceof ApiError)) throw err; // a real bug → route error boundary
      switch (err.code) {
        case ErrorCode.ORGANIZATION_REQUIRED:
          setNeedsOrganization(true);
          setError('organizationCode', { message: err.detail ?? 'Choose an organization.' });
          return;
        case ErrorCode.VALIDATION_FAILED:
          for (const fe of err.fieldErrors) {
            const field = fe.path.replace(/^body\./, '');
            if ((FIELDS as readonly string[]).includes(field)) {
              setError(field as Field, { message: fe.message });
            }
          }
          return;
        case 'NETWORK_ERROR':
          setError('root', { message: 'Cannot reach the server. Check that the API is running.' });
          return;
        default:
          // INVALID_CREDENTIALS, FORBIDDEN, RATE_LIMITED, …: the server's message is user-safe.
          setError('root', {
            message:
              (err.detail ?? err.message) +
              (err.status >= 500 && err.requestId ? ` (ref ${err.requestId})` : ''),
          });
      }
    }
  }

  return (
    // A centred card with the product mark (UI refresh, ADR-0031). Same fields, same words.
    <div className="mx-auto max-w-sm py-8 sm:py-16">
      <div className="mb-6 flex items-center justify-center gap-2.5 text-xl font-semibold tracking-tight text-slate-900">
        <span
          aria-hidden
          className="grid size-10 place-items-center rounded-xl bg-blue-600 text-white shadow-sm"
        >
          <Warehouse className="size-5" />
        </span>
        WMS
      </div>
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
        <p className="mt-1 text-sm text-slate-600">Use your warehouse account.</p>

        {params.get('expired') === '1' && !errors.root && (
          <p
            role="status"
            className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800 ring-1 ring-amber-200 ring-inset"
          >
            Your session ended. Please sign in again.
          </p>
        )}
        {errors.root?.message && (
          <p
            role="alert"
            className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800 ring-1 ring-red-200 ring-inset"
          >
            {errors.root.message}
          </p>
        )}

        <form noValidate onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4">
          <TextField
            label="Email"
            type="email"
            autoComplete="username"
            autoFocus
            error={errors.email?.message}
            {...register('email')}
          />
          <TextField
            label="Password"
            type="password"
            autoComplete="current-password"
            error={errors.password?.message}
            {...register('password')}
          />
          {needsOrganization && (
            <TextField
              label="Organization code"
              autoComplete="organization"
              hint="You belong to several organizations: enter the one to work in."
              error={errors.organizationCode?.message}
              {...register('organizationCode', {
                setValueAs: (v: string) => (v.trim() === '' ? undefined : v.trim().toUpperCase()),
              })}
            />
          )}
          <Button type="submit" disabled={isSubmitting} className="w-full">
            {isSubmitting ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>
      </div>
    </div>
  );
}
