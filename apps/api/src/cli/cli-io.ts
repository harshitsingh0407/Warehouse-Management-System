import { parseArgs } from 'node:util';
import type { z } from 'zod';
import { ValidationError } from '../lib/errors.js';
import { zodIssuesToFieldErrors } from '../middleware/validate.js';

/**
 * Small helpers for the org CLIs (ADR-0032): read `--flag value` arguments, validate them with
 * the same Zod rules as the API, and show a one-time password safely.
 */

/** `--help` / `-h`: print usage and stop before connecting to the database. */
export function printHelpIfAsked(usage: string): boolean {
  const args = process.argv.slice(2);
  if (!args.includes('--help') && !args.includes('-h')) return false;
  process.stdout.write(`${usage}\n`);
  return true;
}

/**
 * Parse `--name value` flags (node:util parseArgs, strict: an unknown or misspelt flag is an
 * error, not silently ignored) and validate them. Bad input becomes a ValidationError, which
 * runCli prints as a readable list.
 */
export function parseFlags<S extends z.ZodType>(
  args: string[],
  flags: Record<string, keyof z.input<S> & string>,
  schema: S,
  usage: string,
): z.output<S> {
  let values: Record<string, string | boolean | undefined>;
  try {
    values = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: Object.fromEntries(Object.keys(flags).map((f) => [f, { type: 'string' as const }])),
    }).values as Record<string, string | undefined>;
  } catch (err) {
    throw new ValidationError([{ path: 'arguments', message: (err as Error).message }], {
      detail: `Invalid arguments.\n\n${usage}\n`,
    });
  }
  const input = Object.fromEntries(
    Object.entries(flags).map(([flag, field]) => [field, values[flag]]),
  );
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const fieldToFlag = Object.fromEntries(Object.entries(flags).map(([f, field]) => [field, f]));
    throw new ValidationError(
      zodIssuesToFieldErrors(parsed.error.issues).map((e) => ({
        path: `--${fieldToFlag[e.path] ?? e.path}`,
        message: input[e.path] === undefined ? 'is required' : e.message,
      })),
      { detail: 'Invalid arguments (run with --help for usage):' },
    );
  }
  return parsed.data;
}

/**
 * Print a temporary password ONCE, straight to the terminal. Deliberately NOT through the
 * logger: logs are kept and shipped to log tools, and a password must never end up there.
 */
export function printOneTimeSecret(lines: string[], password: string): void {
  const body = [...lines, '', `  Temporary password:  ${password}`, ''];
  const footer = [
    'This password is shown ONLY NOW. Share it privately with this',
    'person only (not in a group chat or a ticket). At first sign-in',
    'they must replace it with a password of their own.',
  ];
  const width = Math.max(...[...body, ...footer].map((l) => l.length)) + 2;
  const bar = '─'.repeat(width);
  const row = (l: string) => `│ ${l.padEnd(width - 1)}│`;
  const out = ['', `┌${bar}┐`, ...body.map(row), `├${bar}┤`, ...footer.map(row), `└${bar}┘`, ''];
  process.stdout.write(`${out.join('\n')}\n`);
}
