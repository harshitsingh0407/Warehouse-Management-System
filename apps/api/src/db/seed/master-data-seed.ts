import { readFile } from 'node:fs/promises';
import { and, eq } from 'drizzle-orm';
import { permissionsForRole, type ImportReport, type ImportResource } from '@wms/shared';
import type { Logger } from '../../lib/logger.js';
import type { RequestContext } from '../../lib/request-context.js';
import { createImportService } from '../../modules/masterdata/import/import.service.js';
import type { Db } from '../client.js';
import { memberships, organizations, users } from '../schema/index.js';
import { DEMO_ORG } from './base-seed.js';

/**
 * Demo master data, loaded from the CSV files in apps/api/seed-data/ THROUGH THE IMPORT
 * SERVICE: the seed exercises the same validation, hierarchy rules and audit trail as a user
 * importing a file. Order matters (warehouses → locations → items → partners) because later
 * files refer to codes from earlier ones.
 *
 * Idempotent: a second run reports every row as "unchanged". If someone edited a demo record
 * in the UI, re-seeding puts the demo values back (that's the point of a demo seed).
 */
const SEED_FILES: readonly ImportResource[] = ['warehouses', 'locations', 'items', 'partners'];
const SEED_DIR = new URL('../../../seed-data/', import.meta.url); // same from src/ and dist/
const SEED_ACTOR = 'admin@acme.example.com';

export async function seedMasterData(db: Db, logger: Logger): Promise<ImportReport[]> {
  const ctx = await seedActorContext(db, logger);
  const importer = createImportService(db);
  const reports: ImportReport[] = [];
  for (const resource of SEED_FILES) {
    const csv = await readFile(new URL(`${resource}.csv`, SEED_DIR), 'utf8');
    const report = await importer.importCsv(ctx, resource, csv, false); // throws on any row error
    logger.info(
      { resource, created: report.created, updated: report.updated, unchanged: report.unchanged },
      'seeded master data',
    );
    reports.push(report);
  }
  return reports;
}

export { SEED_DIR };

/**
 * A hand-made request context for the demo admin: services don't know (or care) that no HTTP
 * is involved. Shared by every seed step that goes through a service.
 */
export async function seedActorContext(db: Db, logger: Logger): Promise<RequestContext> {
  const [actor] = await db
    .select({ userId: users.id, orgId: organizations.id })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .innerJoin(organizations, eq(organizations.id, memberships.orgId))
    .where(and(eq(organizations.code, DEMO_ORG.code), eq(users.email, SEED_ACTOR)));
  if (!actor) throw new Error(`seed actor ${SEED_ACTOR} not found: run the base seed first`);

  return {
    requestId: 'db-seed',
    ip: undefined,
    userAgent: 'db:seed',
    log: logger,
    auth: {
      userId: actor.userId,
      orgId: actor.orgId,
      role: 'admin',
      sessionId: 'db-seed',
      permissions: permissionsForRole('admin'),
    },
  };
}
