#!/usr/bin/env node
// Secret scan (Phase 10). Run: pnpm security:secrets
//
// Looks at every file Git would commit (tracked + new, minus .gitignore) and, once there are
// commits, at the whole history. A secret pushed to GitHub must be treated as leaked even if
// it is deleted a minute later: bots scan public pushes within seconds. So this runs BEFORE
// the first push (Phase 11) and in CI on every push afterwards.
//
// It prints the file, line and rule, never the matched value itself.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const RULES = [
  { name: 'private key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/ },
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/ },
  { name: 'Slack token', re: /\bxox[abpr]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'Stripe live key', re: /\b[sr]k_live_[A-Za-z0-9]{20,}\b/ },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'Postman API key', re: /\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}\b/ },
  {
    name: 'JSON Web Token',
    re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  },
  // postgres://user:PASSWORD@host — allowed only for placeholders, references and CI-only values.
  {
    name: 'database URL with a password',
    re: /postgres(?:ql)?:\/\/[^:\s/]+:([^@\s]+)@/,
    allow: (m) => isPlaceholder(m[1]),
  },
  // KEY=value lines for our secret settings: a real value in a committed file is a leak.
  {
    name: 'secret setting with a value',
    re: /^\s*(JWT_ACCESS_SECRET|SEED_USER_PASSWORD|POSTGRES_PASSWORD|DATABASE_PASSWORD)\s*[=:]\s*["']?([^\s"'#]+)/m,
    allow: (m) => isPlaceholder(m[2]),
  },
];

/**
 * Values that are clearly not secrets: references to variables (`${X}`, `${{ secrets.X }}`),
 * placeholders, CI-only throwaways, and anything too short to be a real password or key
 * (test fixtures like 'p', or code such as `JWT_ACCESS_SECRET: z.string()`).
 */
function isPlaceholder(value) {
  return (
    value.length < 12 ||
    value.startsWith('${') ||
    /^(?:CHANGE_ME[\w-]*|ci_only_password|<[^>]+>|\*+|test-only-[\w-]+)$/i.test(value)
  );
}

/** Files whose content is not ours to scan or is generated. */
const SKIP = [/^pnpm-lock\.yaml$/, /\.(png|jpg|jpeg|gif|ico|webp|pdf|woff2?)$/i, /(^|\/)dist\//];

/** This file contains the patterns themselves. */
const SELF = 'scripts/check-secrets.mjs';

function git(args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'], // "no commits yet" is expected, not an error to print
  });
}

function scanText(text, where, findings) {
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const rule of RULES) {
      const m = rule.re.exec(line);
      if (m && !(rule.allow && rule.allow(m))) {
        findings.push(`${where}:${i + 1}  ${rule.name}`);
      }
    }
  });
}

const findings = [];
const files = git(['ls-files', '--cached', '--others', '--exclude-standard'])
  .split('\n')
  .filter((f) => f && f !== SELF && !SKIP.some((re) => re.test(f)));
for (const file of files) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue; // deleted since listing
  }
  scanText(text, file, findings);
}

// History: every line ever added, once commits exist.
let historyChecked = false;
try {
  git(['rev-parse', '--verify', 'HEAD']);
  const patch = git([
    'log',
    '-p',
    '--all',
    '--no-color',
    '--unified=0',
    '--',
    '.',
    `:!${SELF}`,
    ':!pnpm-lock.yaml',
  ]);
  const added = patch
    .split('\n')
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
    .map((l) => l.slice(1))
    .join('\n');
  scanText(added, 'git history', findings);
  historyChecked = true;
} catch {
  // No commits yet: nothing to scan.
}

console.log(
  `Files scanned: ${files.length}; history: ${historyChecked ? 'scanned' : 'no commits yet'}`,
);
if (findings.length > 0) {
  console.error('\nPossible secrets (value not shown):');
  for (const f of findings) console.error(`  ${f}`);
  console.error(
    '\nRemove the value (use an environment variable), rotate it if it was ever shared.',
  );
  process.exit(1);
}
console.log('No secrets found.');
