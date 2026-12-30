import { timestamp, uuid } from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';

/**
 * Column helpers shared by every table, so all tables follow the same conventions
 * (handbook 03 §3):
 *  - primary keys are UUIDv7: globally unique (safe to generate in the app, merge across
 *    databases, expose in URLs) AND time-ordered (new rows go to the end of the B-tree index,
 *    so inserts stay fast at millions of rows, unlike random UUIDv4).
 *  - every timestamp is `timestamptz` (an absolute instant, stored as UTC). Plain `timestamp`
 *    has no time zone and silently breaks when a server or user is in another zone.
 *
 * Note: `uuid` is imported from the package (not ../../lib/ids.js) because drizzle-kit loads
 * schema files with its own bundler; package imports are the most portable.
 */
export const id = () =>
  uuid('id')
    .primaryKey()
    .$defaultFn(() => uuidv7());

export const createdAt = () =>
  timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
