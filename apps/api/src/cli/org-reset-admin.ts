import { resetAdminPassword, ResetAdminInputSchema } from '../modules/org/org.bootstrap.js';
import { parseFlags, printHelpIfAsked, printOneTimeSecret } from './cli-io.js';
import { databaseName, runCli } from './run-cli.js';

/**
 * pnpm org:reset-admin — BREAK-GLASS (emergency) password reset for an organization's admin
 * (platform admin only, ADR-0032).
 *
 * For the one case the app can't solve itself: the organization's only admin forgot their
 * password, so nobody inside the organization can reset it. Gives that admin a new temporary
 * password (printed once, must be changed at sign-in), ends all their sessions, and records
 * `org.admin.password_reset` in that organization's audit log. It refuses anyone who is not an
 * active admin of the given organization.
 */
const USAGE = `Usage:
  pnpm org:reset-admin --org BLINKIT --email admin@blinkit.example

  --org    Organization code
  --email  Email of an active admin of that organization`;

if (!printHelpIfAsked(USAGE)) {
  await runCli('org:reset-admin', async ({ config, logger, db, args }) => {
    const input = parseFlags(args, { org: 'code', email: 'email' }, ResetAdminInputSchema, USAGE);
    const result = await resetAdminPassword(db, input);

    logger.warn(
      {
        database: databaseName(config.DATABASE_URL),
        organization: result.organization.code,
        adminUserId: result.admin.id,
        sessionsEnded: result.sessionsEnded,
      },
      'break-glass admin password reset',
    );
    const lines = [
      `Admin password reset: ${result.organization.name} (${result.organization.code})`,
      '',
      `  Admin:              ${result.admin.displayName} <${result.admin.email}>`,
      `  Sessions ended:     ${result.sessionsEnded}`,
    ];
    if (result.otherOrganizations > 0) {
      lines.push(
        `  Note: this person also belongs to ${result.otherOrganizations} other organization(s);`,
        '        the new password applies there too.',
      );
    }
    printOneTimeSecret(lines, result.temporaryPassword);
  });
}
