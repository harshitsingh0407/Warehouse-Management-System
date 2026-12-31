import { randomInt } from 'node:crypto';

/**
 * Generated temporary passwords (ADR-0032), e.g. "K7QM-2XRP-9VHD-4TNC".
 *
 * Used by `pnpm org:create` (first admin), by an admin adding a member, and by password resets.
 * The person gets it once (terminal or dialog) and must replace it at first sign-in.
 *
 *  - 16 characters from a 31-character alphabet ≈ 79 bits of randomness: far beyond guessing,
 *    even before the login rate limits.
 *  - crypto.randomInt draws from the OS's secure random source WITHOUT modulo bias (each
 *    character is equally likely). Math.random would be predictable.
 *  - No look-alike characters (0/O, 1/I/L), and upper-case only, so it can be read out over
 *    the phone or typed from a screenshot without mistakes.
 *  - Groups of four with dashes make it easy to read back and check.
 */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const GROUPS = 4;
const GROUP_SIZE = 4;

export function generateTemporaryPassword(): string {
  const groups: string[] = [];
  for (let g = 0; g < GROUPS; g++) {
    let group = '';
    for (let i = 0; i < GROUP_SIZE; i++) group += ALPHABET[randomInt(ALPHABET.length)];
    groups.push(group);
  }
  return groups.join('-');
}

/** Pattern of a generated password; tests use it, and it documents the format. */
export const TEMPORARY_PASSWORD_PATTERN = /^[2-9A-HJKMNP-Z]{4}(-[2-9A-HJKMNP-Z]{4}){3}$/;
