import { useQuery } from '@tanstack/react-query';
import { MemberListResponseSchema } from '@wms/shared';
import { ErrorPanel } from '../../components/ui/error-panel';
import { apiFetch } from '../../lib/api-client';

const orgKeys = {
  all: ['org'] as const,
  members: () => [...orgKeys.all, 'members'] as const,
};

function useMembers() {
  return useQuery({
    queryKey: orgKeys.members(),
    queryFn: ({ signal }) => apiFetch('/org/members', { schema: MemberListResponseSchema, signal }),
  });
}

/**
 * Members of the CURRENT organization (GET /api/v1/org/members, needs users:read).
 * The organization is never sent by the browser: the API takes it from the signed token.
 */
export function MembersPage() {
  const { data, error, isPending, isFetching, refetch } = useMembers();

  return (
    <section>
      <h1 className="text-2xl font-semibold tracking-tight">Organization members</h1>
      {isPending && <p className="mt-4 text-sm text-slate-500">Loading…</p>}
      {error && (
        <ErrorPanel
          className="mt-4"
          error={error}
          what="the members"
          onRetry={() => void refetch()}
          isRetrying={isFetching}
        />
      )}
      {data && (
        <table className="mt-6 w-full overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm text-left text-sm">
          <thead className="bg-slate-50 text-xs text-slate-600 uppercase">
            <tr>
              <th className="px-4 py-2">Name</th>
              <th className="px-4 py-2">Email</th>
              <th className="px-4 py-2">Role</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2">Last sign-in</th>
            </tr>
          </thead>
          <tbody>
            {data.data.map((m) => (
              <tr key={m.userId} className="border-t border-slate-100">
                <td className="px-4 py-2 font-medium">{m.displayName}</td>
                <td className="px-4 py-2 text-slate-600">{m.email}</td>
                <td className="px-4 py-2">{m.role}</td>
                <td className="px-4 py-2">{m.isActive ? 'Active' : 'Inactive'}</td>
                <td className="px-4 py-2 text-slate-600">
                  {m.lastLoginAt ? new Date(m.lastLoginAt).toLocaleString() : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
