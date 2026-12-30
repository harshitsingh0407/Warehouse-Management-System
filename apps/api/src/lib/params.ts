import { z } from 'zod';

/** `/:id` route parameter: a UUID, or a 400 before any SQL runs. Shared by every module. */
export const IdParamsSchema = z.object({ id: z.uuid('Invalid id') });

/** Body of state-changing commands on versioned records (cancel…): the version the client saw. */
export const VersionBodySchema = z.object({ version: z.number().int().positive() });
