/** Minimum length for the demo password; a weak demo password on a public URL is a real risk. */
const MIN_PASSWORD_LENGTH = 12;

/** Password for every demo user, from SEED_USER_PASSWORD (git-ignored .env / platform secret). */
export function readSeedPassword(source: NodeJS.ProcessEnv = process.env): string {
  const password = source.SEED_USER_PASSWORD;
  if (!password || password.length < MIN_PASSWORD_LENGTH || password.startsWith('CHANGE_ME')) {
    throw new Error(
      `SEED_USER_PASSWORD must be set (at least ${MIN_PASSWORD_LENGTH} characters, not the placeholder). ` +
        'Add it to apps/api/.env — it becomes the password of every demo user.',
    );
  }
  return password;
}
