import {
  ErrorCode,
  type ImportReport,
  type ImportResource,
  type ImportRowError,
} from '@wms/shared';
import { withTx, type Db } from '../../../db/client.js';
import { AppError, BusinessRuleError } from '../../../lib/errors.js';
import { translatePgError } from '../../../lib/pg-errors.js';
import type { RequestContext } from '../../../lib/request-context.js';
import { recordAudit } from '../../audit/audit.repository.js';
import { tenantOf } from '../../../lib/guards.js';
import { parseCsv } from './csv.js';
import { IMPORTERS } from './importers.js';

/**
 * CSV import (ADR-0015).
 *
 *   BEGIN
 *     for each row:  SAVEPOINT → upsert row (same rules as the API) → RELEASE
 *                    on error: ROLLBACK TO SAVEPOINT, remember "line 7: code already used"
 *     dry run or any error → ROLLBACK everything      (report what WOULD happen)
 *     otherwise            → audit "import.completed" → COMMIT
 *
 * Why savepoints: in PostgreSQL one failed statement aborts the whole transaction. A savepoint
 * is a "mini-transaction" inside it, so a bad row is undone alone and the loop continues; we
 * collect EVERY error in one pass instead of stopping at the first.
 *
 * Why the dry run really executes: only the database can tell that a code is taken, a parent
 * exists, or a barcode belongs to another item. Running the real thing and rolling back gives
 * an exact preview at the cost of a little work.
 */

/** Thrown inside the transaction to force a rollback; carries nothing, caught just outside. */
class Rollback extends Error {}

/** Turn whatever a row threw into readable row errors; unknown errors are real bugs → rethrow. */
function toRowErrors(line: number, err: unknown): ImportRowError[] {
  const appError = err instanceof AppError ? err : translatePgError(err);
  if (!appError) throw err;
  if (appError.errors && appError.errors.length > 0) {
    return appError.errors.map((e) => ({
      line,
      field: e.path.startsWith('body.') ? e.path.slice('body.'.length) : null,
      message: e.message,
    }));
  }
  return [{ line, field: null, message: appError.detail ?? appError.title }];
}

export function createImportService(db: Db) {
  return {
    async importCsv(
      ctx: RequestContext,
      resource: ImportResource,
      csvText: string,
      dryRun: boolean,
    ): Promise<ImportReport> {
      const { orgId, userId } = tenantOf(ctx);
      const { columns, rows } = parseCsv(csvText, resource); // 400 on structural problems
      const importRow = IMPORTERS[resource];
      const report: ImportReport = {
        resource,
        dryRun,
        committed: false,
        totalRows: rows.length,
        created: 0,
        updated: 0,
        unchanged: 0,
        errors: [],
      };
      const started = Date.now();

      try {
        await withTx(db, async (tx) => {
          for (const row of rows) {
            try {
              // Nested transaction = SAVEPOINT (drizzle issues SAVEPOINT / RELEASE / ROLLBACK TO).
              const outcome = await tx.transaction((sp) => importRow(sp, ctx, row.values, columns));
              report[outcome] += 1;
            } catch (err) {
              report.errors.push(...toRowErrors(row.line, err));
            }
          }
          if (dryRun || report.errors.length > 0) throw new Rollback();
          await recordAudit(tx, ctx, {
            action: 'import.completed',
            orgId,
            actorUserId: userId,
            entityType: resource,
            details: {
              totalRows: report.totalRows,
              created: report.created,
              updated: report.updated,
              unchanged: report.unchanged,
            },
          });
        });
        report.committed = true;
      } catch (err) {
        if (!(err instanceof Rollback)) throw err;
      }

      ctx.log.info(
        {
          resource,
          dryRun,
          committed: report.committed,
          totalRows: report.totalRows,
          created: report.created,
          updated: report.updated,
          unchanged: report.unchanged,
          errorCount: report.errors.length,
          durationMs: Date.now() - started,
        },
        'csv import finished',
      );

      if (!dryRun && report.errors.length > 0) {
        const failedLines = new Set(report.errors.map((e) => e.line)).size;
        throw new BusinessRuleError(ErrorCode.IMPORT_REJECTED, {
          detail: `${failedLines} of ${report.totalRows} rows have errors, so nothing was saved. Fix them and import again.`,
          errors: report.errors.map((e) => ({
            path: e.field ? `line.${e.line}.${e.field}` : `line.${e.line}`,
            message: e.message,
          })),
        });
      }
      return report;
    },
  };
}

export type ImportService = ReturnType<typeof createImportService>;
