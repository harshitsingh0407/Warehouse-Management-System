import { hash, verify } from '@node-rs/argon2';

/**
 * Password hashing with argon2id (ADR-0004).
 *
 * Why not SHA-256? Fast hashes let an attacker with a leaked table try billions of guesses
 * per second on a GPU. argon2id is deliberately slow AND memory-hard (each guess needs
 * ~19 MiB of RAM), which makes GPU/ASIC cracking impractical. Parameters follow the OWASP
 * Password Storage Cheat Sheet minimum: m=19 MiB, t=2, p=1 (~20-50 ms per hash on a server).
 *
 * The output is a self-describing PHC string: "$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>".
 * Algorithm, parameters and a random per-password salt are inside it, so parameters can be
 * raised later and old hashes still verify.
 *
 * @node-rs/argon2 is a Rust implementation with prebuilt binaries per OS (no install script,
 * no compiler needed), and it runs off the main thread so hashing doesn't block other requests.
 */
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

/** Never throws for a wrong password; returns false. Throws only on a malformed hash. */
export function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  return verify(passwordHash, password);
}

/**
 * Timing-attack guard for login. If the email doesn't exist we still run one verification
 * against this dummy hash, so "unknown email" and "wrong password" take the same time and an
 * attacker can't discover which emails have accounts by measuring response times.
 */
let dummyHash: Promise<string> | undefined;
export async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= hashPassword('dummy-password-for-timing-equalisation');
  await verify(await dummyHash, password);
}
