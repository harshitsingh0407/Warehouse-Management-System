import {
  createOrganizationWithAdmin,
  CreateOrganizationInputSchema,
} from '../modules/org/org.bootstrap.js';
import { parseFlags, printHelpIfAsked, printOneTimeSecret } from './cli-io.js';
import { databaseName, runCli } from './run-cli.js';

/**
 * pnpm org:create — onboard a new client organization (platform admin only, ADR-0032).
 *
 * Creates, in ONE transaction: the organization, its first admin user (generated temporary
 * password, hashed with argon2id) and the admin membership, plus an audit row. The temporary
 * password is printed once; at first sign-in the admin must set their own. The new
 * organization starts empty: no other organization's data is read or changed.
 *
 * There is no --password flag on purpose: a password typed on the command line ends up in the
 * shell history and in the process list.
 */
const USAGE = `Usage:
  pnpm org:create --code BLINKIT --name "Blinkit Raebareli" \\
                  --admin-email admin@blinkit.example --admin-name "Ravi Admin"

  --code         Organization code used at sign-in: 2-32 of A-Z 0-9 - _ (e.g. BLINKIT)
  --name         Organization name shown in the app
  --admin-email  Email of the organization's first admin (must not be registered yet)
  --admin-name   Display name of that admin`;

if (!printHelpIfAsked(USAGE)) {
  await runCli('org:create', async ({ config, logger, db, args }) => {
    const input = parseFlags(
      args,
      { code: 'code', name: 'name', 'admin-email': 'adminEmail', 'admin-name': 'adminName' },
      CreateOrganizationInputSchema,
      USAGE,
    );
    const result = await createOrganizationWithAdmin(db, input);

    // The log line is for the operator's records: ids and codes, never the password.
    logger.info(
      {
        database: databaseName(config.DATABASE_URL),
        organization: result.organization.code,
        organizationId: result.organization.id,
        adminUserId: result.admin.id,
      },
      'organization created',
    );
    printOneTimeSecret(
      [
        `Organization created: ${result.organization.name} (${result.organization.code})`,
        '',
        `  Admin:              ${result.admin.displayName} <${result.admin.email}>`,
        `  Organization code:  ${result.organization.code}`,
      ],
      result.temporaryPassword,
    );
  });
}
