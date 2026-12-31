import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  MemberCreatedResponseSchema,
  MemberListResponseSchema,
  MemberResponseSchema,
  PasswordResetResponseSchema,
  type CreateMemberRequest,
  type Role,
} from '@wms/shared';
import { apiFetch } from '../../lib/api-client';

/**
 * Members of the CURRENT organization (ADR-0032). The organization is never sent by the
 * browser: the API takes it from the signed token, so these calls can only ever reach the
 * admin's own organization.
 */
export const orgKeys = {
  all: ['org'] as const,
  members: () => [...orgKeys.all, 'members'] as const,
};

export function useMembers() {
  return useQuery({
    queryKey: orgKeys.members(),
    queryFn: ({ signal }) => apiFetch('/org/members', { schema: MemberListResponseSchema, signal }),
  });
}

/** Every change refreshes the list afterwards, success or not (someone else may have acted). */
function useMemberMutation<TInput, TOutput>(fn: (input: TInput) => Promise<TOutput>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: orgKeys.members() }),
  });
}

/** POST /org/members → { member, temporaryPassword } (shown once). */
export function useCreateMember() {
  return useMemberMutation((body: CreateMemberRequest) =>
    apiFetch('/org/members', { method: 'POST', body, schema: MemberCreatedResponseSchema }),
  );
}

export function useChangeRole() {
  return useMemberMutation(({ userId, role }: { userId: string; role: Role }) =>
    apiFetch(`/org/members/${userId}`, {
      method: 'PATCH',
      body: { role },
      schema: MemberResponseSchema,
    }),
  );
}

export function useSetMemberActive() {
  return useMemberMutation(({ userId, active }: { userId: string; active: boolean }) =>
    apiFetch(`/org/members/${userId}/${active ? 'reactivate' : 'deactivate'}`, {
      method: 'POST',
      schema: MemberResponseSchema,
    }),
  );
}

/** POST /org/members/:userId/reset-password → { member, temporaryPassword } (shown once). */
export function useResetPassword() {
  return useMemberMutation((userId: string) =>
    apiFetch(`/org/members/${userId}/reset-password`, {
      method: 'POST',
      schema: PasswordResetResponseSchema,
    }),
  );
}
