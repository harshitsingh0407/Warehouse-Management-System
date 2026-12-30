import { defineConfig } from 'drizzle-kit';

/**
 * drizzle-kit configuration (developer tool only, never shipped in the image).
 *   pnpm db:generate         → diff src/db/schema against the last snapshot, write a new
 *                              SQL migration into ./drizzle (review it, then commit it)
 *   pnpm db:generate:custom  → empty migration for hand-written SQL (triggers, functions)
 * Generating needs NO database connection. Applying migrations is done by our own runner
 * (src/db/migrate.ts), which also runs in production where drizzle-kit isn't installed.
 */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './drizzle',
  strict: true,
  verbose: true,
});
