#!/usr/bin/env node
/**
 * Load and concurrency test for the WMS API (Phase 10, handbook 11). Plain Node 20+, no
 * dependencies: `fetch` for HTTP, `performance.now()` for timing.
 *
 *   node scripts/load-test.mjs [options]
 *
 * Scenarios (all by default, in this order):
 *   read   N readers hammer the list/dashboard endpoints for D seconds  → throughput, p50/95/99
 *   write  W workers move stock back and forth between two bins         → write latency, no lost updates
 *   race   30 people try to take the LAST 5 units at the same instant   → exactly 5 succeed
 *   login  a burst of failed sign-ins                                    → 429 / 503, never a crash
 * After write and race it calls /inventory/reconcile: the ledger must still equal the balances.
 *
 * ⚠ It CHANGES STOCK (adjustments and moves) and the login burst locks sign-in from this
 * machine's IP for 15 minutes (until the API restarts). Run it ONLY against a disposable,
 * freshly seeded database (wms_test / a CI Postgres), never wms_dev or a client's data.
 *
 * Options:
 *   --base <url>        API origin (default http://localhost:3001). Non-localhost needs --allow-remote.
 *   --scenarios <list>  comma list of read,write,race,login (default all)
 *   --duration <s>      seconds for read and write (default 30)
 *   --readers <n>       concurrent readers (default 50)
 *   --writers <n>       concurrent writers (default 20)
 *   --racers <n>        concurrent takers of the last 5 units (default 30)
 *   --burst <n>         concurrent failed sign-ins (default 60)
 *   --json <file>       also write the results as JSON
 * Environment:
 *   LOAD_PASSWORD       the seed users' password of THAT database (required, never printed)
 *
 * Capacity runs: start the API with RATE_LIMIT_PER_MINUTE and USER_RATE_LIMIT_PER_MINUTE
 * raised (e.g. 1000000), otherwise you measure the rate limiter, not the system. The script
 * warns when it sees 429s outside the login scenario.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

// ------------------------------------------------------------------ options

const { values: opt } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://localhost:3001' },
    scenarios: { type: 'string', default: 'read,write,race,login' },
    duration: { type: 'string', default: '30' },
    readers: { type: 'string', default: '50' },
    writers: { type: 'string', default: '20' },
    racers: { type: 'string', default: '30' },
    burst: { type: 'string', default: '60' },
    json: { type: 'string' },
    'allow-remote': { type: 'boolean', default: false },
  },
});

const BASE = opt.base.replace(/\/$/, '');
const API = `${BASE}/api/v1`;
const SCENARIOS = new Set(opt.scenarios.split(',').map((s) => s.trim()));
const DURATION_MS = Number(opt.duration) * 1000;
const READERS = Number(opt.readers);
const WRITERS = Number(opt.writers);
const RACERS = Number(opt.racers);
const BURST = Number(opt.burst);
const RACE_STOCK = 5;
const PASSWORD = process.env.LOAD_PASSWORD;
const USERS = {
  admin: 'admin@acme.example.com',
  manager: 'manager@acme.example.com',
  operator: 'operator@acme.example.com',
  viewer: 'viewer@acme.example.com',
};

if (!PASSWORD) fail('Set LOAD_PASSWORD to the seed password of the disposable database.');
if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(BASE) && !opt['allow-remote']) {
  fail(
    `${BASE} is not localhost. This script writes data; pass --allow-remote only for a disposable environment.`,
  );
}

function fail(message) {
  console.error(`✖ ${message}`);
  process.exit(2);
}

// ------------------------------------------------------------------ HTTP + stats

/** One request, timed. Never throws: a network error becomes status 0. */
async function call(method, path, { token, body, idempotent = false } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (idempotent) headers['Idempotency-Key'] = randomUUID();
  const started = performance.now();
  try {
    const res = await fetch(`${API}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const ms = performance.now() - started;
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    return { status: res.status, ms, json };
  } catch (err) {
    return {
      status: 0,
      ms: performance.now() - started,
      json: { code: 'NETWORK_ERROR', detail: String(err) },
    };
  }
}

function createStats() {
  const times = [];
  const statuses = {};
  return {
    add(r) {
      times.push(r.ms);
      statuses[r.status] = (statuses[r.status] ?? 0) + 1;
    },
    summary(elapsedMs) {
      const sorted = [...times].sort((a, b) => a - b);
      const pct = (p) =>
        sorted.length
          ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
          : 0;
      return {
        requests: sorted.length,
        perSecond: elapsedMs ? Math.round((sorted.length / elapsedMs) * 1000) : undefined,
        p50: Math.round(pct(50)),
        p95: Math.round(pct(95)),
        p99: Math.round(pct(99)),
        max: Math.round(sorted.at(-1) ?? 0),
        statuses,
      };
    },
  };
}

async function signIn(role) {
  const r = await call('POST', '/auth/login', { body: { email: USERS[role], password: PASSWORD } });
  if (r.status !== 200) fail(`sign-in as ${role} failed with ${r.status} ${r.json?.code ?? ''}`);
  return r.json.accessToken;
}

async function reconcile(adminToken) {
  const r = await call('GET', '/inventory/reconcile', { token: adminToken });
  if (r.status !== 200) return { ok: false, detail: `reconcile returned ${r.status}` };
  return {
    ok: r.json.ok,
    balancesChecked: r.json.balancesChecked,
    mismatches: r.json.mismatches.length,
  };
}

/** Run `worker(i)` on `n` workers until `deadline`. */
async function closedLoop(n, deadline, worker) {
  await Promise.all(
    Array.from({ length: n }, async (_, i) => {
      while (performance.now() < deadline) await worker(i);
    }),
  );
}

// ------------------------------------------------------------------ fixtures

/** Two bins in the same warehouse and one item: what write and race shuffle stock between. */
async function findBins(token) {
  const r = await call('GET', '/inventory/balances?limit=100&hideZero=false', { token });
  if (r.status !== 200) fail(`could not list balances (${r.status})`);
  const rows = r.json.data.filter((b) => b.locationType === 'STORAGE');
  for (const src of rows) {
    const dest = rows.find(
      (b) => b.warehouseId === src.warehouseId && b.locationId !== src.locationId,
    );
    if (dest) return { item: src.itemId, sku: src.sku, from: src, to: dest };
  }
  fail('need two bins in one warehouse with stock rows; reset and seed the database first');
}

/** Adjust so that exactly `target` units are available in the bin. */
async function setAvailable(token, bins, target) {
  const q = `/inventory/balances?locationId=${bins.from.locationId}&itemId=${bins.item}&hideZero=false`;
  const r = await call('GET', q, { token });
  const available = r.json?.data?.[0]?.available ?? 0;
  const delta = target - available;
  if (delta === 0) return;
  const adj = await call('POST', '/inventory/adjustments', {
    token,
    idempotent: true,
    body: {
      locationId: bins.from.locationId,
      itemId: bins.item,
      qtyDelta: delta,
      reason: 'DATA_CORRECTION',
      note: 'load test setup',
    },
  });
  if (adj.status !== 201)
    fail(`setup adjustment failed with ${adj.status} ${adj.json?.code ?? ''}`);
}

function move(token, from, to, item) {
  return call('POST', '/inventory/moves', {
    token,
    idempotent: true,
    body: { fromLocationId: from, toLocationId: to, itemId: item, qty: 1, note: 'load test' },
  });
}

// ------------------------------------------------------------------ scenarios

async function readScenario(tokens) {
  const paths = [
    '/inventory/balances?limit=25',
    '/inventory/transactions?limit=25',
    '/asns?limit=25',
    '/orders?limit=25',
    '/dashboard',
  ];
  const stats = createStats();
  const started = performance.now();
  await closedLoop(READERS, started + DURATION_MS, async (i) => {
    const r = await call('GET', paths[i % paths.length], { token: tokens[i % tokens.length] });
    stats.add(r);
  });
  return stats.summary(performance.now() - started);
}

async function writeScenario(adminToken, workerTokens, bins) {
  await setAvailable(adminToken, bins, WRITERS);
  const stats = createStats();
  const started = performance.now();
  await closedLoop(WRITERS, started + DURATION_MS, async (i) => {
    const token = workerTokens[i % workerTokens.length];
    stats.add(await move(token, bins.from.locationId, bins.to.locationId, bins.item)); // take one unit there…
    stats.add(await move(token, bins.to.locationId, bins.from.locationId, bins.item)); // …and bring it back
  });
  const summary = stats.summary(performance.now() - started);
  return { ...summary, reconcile: await reconcile(adminToken) };
}

async function raceScenario(adminToken, workerTokens, bins) {
  await setAvailable(adminToken, bins, RACE_STOCK);
  const stats = createStats();
  const codes = {};
  const started = performance.now();
  // Every request is created before any is awaited: they reach the API together.
  const results = await Promise.all(
    Array.from({ length: RACERS }, (_, i) =>
      move(
        workerTokens[i % workerTokens.length],
        bins.from.locationId,
        bins.to.locationId,
        bins.item,
      ),
    ),
  );
  for (const r of results) {
    stats.add(r);
    const code = r.status === 201 ? 'MOVED' : (r.json?.code ?? String(r.status));
    codes[code] = (codes[code] ?? 0) + 1;
  }
  const succeeded = codes.MOVED ?? 0;
  return {
    ...stats.summary(performance.now() - started),
    outcomes: codes,
    expectedSuccesses: RACE_STOCK,
    correct: succeeded === RACE_STOCK,
    reconcile: await reconcile(adminToken),
  };
}

async function loginScenario() {
  const stats = createStats();
  const codes = {};
  const started = performance.now();
  const results = await Promise.all(
    Array.from({ length: BURST }, (_, i) =>
      call('POST', '/auth/login', {
        body: { email: `loadtest-${i}@nowhere.example`, password: 'wrong-password-123' },
      }),
    ),
  );
  for (const r of results) {
    stats.add(r);
    const code = r.json?.code ?? String(r.status);
    codes[`${r.status} ${code}`] = (codes[`${r.status} ${code}`] ?? 0) + 1;
  }
  const crashed = results.filter(
    (r) => r.status === 0 || (r.status >= 500 && r.status !== 503),
  ).length;
  return { ...stats.summary(performance.now() - started), outcomes: codes, correct: crashed === 0 };
}

// ------------------------------------------------------------------ main

const health = await call('GET', '/health');
if (health.status !== 200) fail(`API not healthy at ${BASE} (status ${health.status})`);

const results = {
  base: BASE,
  startedAt: new Date().toISOString(),
  options: { DURATION_MS, READERS, WRITERS, RACERS, BURST },
};
const needsTokens = ['read', 'write', 'race'].some((s) => SCENARIOS.has(s));
let tokens;
if (needsTokens) {
  tokens = {
    admin: await signIn('admin'),
    manager: await signIn('manager'),
    operator: await signIn('operator'),
    viewer: await signIn('viewer'),
  };
}
const workerTokens = tokens ? [tokens.admin, tokens.manager, tokens.operator] : [];
const bins =
  SCENARIOS.has('write') || SCENARIOS.has('race') ? await findBins(tokens.admin) : undefined;

function print(name, r) {
  const { statuses, outcomes, reconcile: rec, ...rest } = r;
  console.log(`\n■ ${name}`);
  console.table(rest);
  console.log('  statuses:', JSON.stringify(statuses));
  if (outcomes) console.log('  outcomes:', JSON.stringify(outcomes));
  if (rec) console.log('  reconcile:', JSON.stringify(rec));
  if ((statuses['429'] ?? 0) > 0 && name !== 'login') {
    console.warn(
      '  ⚠ 429s seen: raise RATE_LIMIT_PER_MINUTE / USER_RATE_LIMIT_PER_MINUTE for a capacity run.',
    );
  }
}

if (SCENARIOS.has('read')) {
  console.log(`read: ${READERS} readers for ${DURATION_MS / 1000}s…`);
  results.read = await readScenario(Object.values(tokens));
  print('read', results.read);
}
if (SCENARIOS.has('write')) {
  console.log(
    `\nwrite: ${WRITERS} workers moving ${bins.sku} ${bins.from.locationCode} ⇄ ${bins.to.locationCode} for ${DURATION_MS / 1000}s…`,
  );
  results.write = await writeScenario(tokens.admin, workerTokens, bins);
  print('write', results.write);
}
if (SCENARIOS.has('race')) {
  console.log(
    `\nrace: ${RACERS} people take the last ${RACE_STOCK} × ${bins.sku} from ${bins.from.locationCode} at once…`,
  );
  results.race = await raceScenario(tokens.admin, workerTokens, bins);
  print('race', results.race);
}
if (SCENARIOS.has('login')) {
  console.log(`\nlogin: ${BURST} failed sign-ins at once…`);
  results.login = await loginScenario();
  print('login', results.login);
}

const checks = [
  results.write && { name: 'write: ledger = balances', ok: results.write.reconcile.ok },
  results.race && { name: `race: exactly ${RACE_STOCK} succeeded`, ok: results.race.correct },
  results.race && { name: 'race: ledger = balances', ok: results.race.reconcile.ok },
  results.login && { name: 'login: no crashes (only 401/429/503)', ok: results.login.correct },
  results.read && {
    name: 'read: no 5xx',
    ok: !Object.keys(results.read.statuses).some((s) => s >= 500 || s === '0'),
  },
].filter(Boolean);

console.log('\n■ correctness');
for (const c of checks) console.log(`  ${c.ok ? '✔' : '✖'} ${c.name}`);
results.checks = checks;
if (opt.json) writeFileSync(opt.json, JSON.stringify(results, null, 2));
process.exit(checks.every((c) => c.ok) ? 0 : 1);
