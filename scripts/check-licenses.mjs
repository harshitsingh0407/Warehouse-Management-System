#!/usr/bin/env node
// Licence check for production dependencies (Phase 10). Run: pnpm security:licenses
//
// Why: a dependency under a "copyleft" licence (GPL, AGPL) can oblige us to publish our own
// source code if we ship it. Clients' legal teams ask for this list. Only licences on the
// allow-list pass; anything else (or no licence at all) fails the build until a human decides.
import { execFileSync } from 'node:child_process';

const ALLOWED = new Set([
  'MIT',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
]);

// pnpm prints JSON grouped by licence: { "MIT": [{ name, versions, ... }], ... }
const raw = execFileSync('pnpm', ['licenses', 'list', '--prod', '--json', '--recursive'], {
  encoding: 'utf8',
  shell: process.platform === 'win32', // pnpm is a .cmd shim on Windows
});
const byLicense = JSON.parse(raw);

let total = 0;
const rejected = [];
for (const [license, packages] of Object.entries(byLicense)) {
  total += packages.length;
  // "(MIT OR Apache-2.0)" passes if any choice is allowed.
  const choices = license.replace(/[()]/g, '').split(/\s+OR\s+/);
  if (!choices.some((c) => ALLOWED.has(c.trim()))) {
    for (const p of packages) rejected.push(`${p.name}@${p.versions.join(',')}  ${license}`);
  }
}

console.log(`Production dependencies checked: ${total}`);
for (const [license, packages] of Object.entries(byLicense)) {
  console.log(`  ${license.padEnd(14)} ${packages.length}`);
}
if (rejected.length > 0) {
  console.error(`\nNot on the allow-list (decide, then add an exception or replace):`);
  for (const r of rejected) console.error(`  ${r}`);
  process.exit(1);
}
console.log('All licences are on the allow-list.');
