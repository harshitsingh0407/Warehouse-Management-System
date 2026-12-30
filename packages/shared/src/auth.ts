import { z } from 'zod';
import { PermissionSchema, RoleSchema } from './rbac.js';

/**
 * Auth contracts, used by both sides:
 * - the API validates request bodies with them,
 * - the web app validates the login form with the SAME schema and validates responses.
 * One definition means the browser and the server can never disagree on the rules.
 */

/** Organization codes are short, upper-case identifiers, e.g. "DEMO". */
export const OrganizationCodeSchema = z
  .string()
  .trim()
  .min(2)
  .max(32)
  .regex(/^[A-Z0-9_-]+$/, 'Use upper-case letters, digits, "-" or "_"');

export const LoginRequestSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address').max(254)),
  // No complexity rules on login: rules belong to password *creation*. Max length guards the
  // hasher against huge inputs (a cheap denial-of-service vector).
  password: z.string().min(1, 'Password is required').max(256),
  /** Required only when the user belongs to more than one organization. */
  organizationCode: OrganizationCodeSchema.optional(),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const SessionUserSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  displayName: z.string(),
});

export const SessionOrganizationSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
});

/** Who is logged in, in which organization, and what they may do. */
export const SessionSchema = z.object({
  user: SessionUserSchema,
  organization: SessionOrganizationSchema,
  role: RoleSchema,
  permissions: z.array(PermissionSchema),
});
export type Session = z.infer<typeof SessionSchema>;

/**
 * Returned by POST /auth/login and POST /auth/refresh. The access token goes into JS memory
 * only (never localStorage); the refresh token is NOT in the body: it is an httpOnly cookie
 * that JavaScript cannot read.
 */
export const AuthResponseSchema = SessionSchema.extend({
  accessToken: z.string().min(1),
  /** Seconds until the access token expires. */
  expiresIn: z.number().int().positive(),
});
export type AuthResponse = z.infer<typeof AuthResponseSchema>;

/** GET /auth/me */
export const MeResponseSchema = SessionSchema;
export type MeResponse = z.infer<typeof MeResponseSchema>;

/** GET /org/members: users of the current organization (RBAC demo endpoint). */
export const MemberSchema = z.object({
  userId: z.uuid(),
  email: z.string(),
  displayName: z.string(),
  role: RoleSchema,
  isActive: z.boolean(),
  lastLoginAt: z.iso.datetime({ offset: true }).nullable(),
});
export type Member = z.infer<typeof MemberSchema>;
/** List envelope per conventions §5 (`page` is added when the list becomes paginated). */
export const MemberListResponseSchema = z.object({ data: z.array(MemberSchema) });
export type MemberListResponse = z.infer<typeof MemberListResponseSchema>;
