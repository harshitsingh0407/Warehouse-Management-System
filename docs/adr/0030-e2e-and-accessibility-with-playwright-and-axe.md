# ADR-0030: End-to-end and accessibility tests with Playwright + axe; API contract with Postman CLI

- **Status:** Accepted
- **Date:** 2026-12-28
- **Builds on:** [ADR-0011](0011-dependency-supply-chain-policy.md)

## Context

The API has 214 integration tests and the web app 56 unit tests, but nothing proved the **whole
thing** works together in a real browser: the production build, its CSP, the proxy, the API and
the database. Nothing checked accessibility (screen readers, keyboard, colour contrast) either,
and the demo flow was only ever clicked through by hand.

## Options considered

1. **Playwright**: Microsoft's browser automation; runs Chromium, Edge, Firefox, WebKit; auto-waits
   for elements; traces with screenshots on failure; first-class TypeScript.
2. **Cypress**: popular, but runs inside the browser (harder for multi-tab and downloads), and its
   parallel runs are a paid cloud feature.
3. **Manual click-through before each demo**: what we did; slow and easy to forget.

Accessibility: **axe-core** (Deque) is the standard rules engine behind most accessibility
checkers; `@axe-core/playwright` runs it inside a Playwright page.

API contract: our Supertest tests run inside the API process. A **Postman collection** run by
**Postman CLI** checks the API from outside over real HTTP, and can later point at staging.

## Decision

- **Playwright 1.66 + `@axe-core/playwright`**, dev dependencies of `@wms/web` only (axe-core is
  MPL-2.0: fine for a dev tool, never shipped to users).
- Tests run against the **production build** served by `vite preview` (same security headers as
  nginx), proxied to an API on a **freshly reset disposable database**. Never `wms_dev`.
- Locally they use the **Microsoft Edge already installed** (`channel: 'msedge'`): no browser
  download. CI downloads Chromium.
- Four spec files (`apps/web/e2e/`):
  - `demo-flow.spec.ts`: the client demo as one story, receive 9 good + 1 damaged → put away →
    allocate → pick (wrong bin refused) → ship with tracking → packing slip;
  - `accessibility.spec.ts`: every main page for each role: one `<h1>`, page title
    `"<h1> · WMS"`, axe WCAG 2.1 A + AA with **serious/critical = fail**, no CSP violations;
  - `keyboard.spec.ts`: sign in with the keyboard only, the skip link, focus moves to the new
    page's heading after navigation, a visible focus ring;
  - `errors.spec.ts`: a mocked 503 shows the error panel and recovers; the API going away shows
    the connection banner; an unknown page is titled.
- **Postman CLI** runs `postman/wms-api.postman_collection.json` (19 requests, 89 assertions,
  read-only) without signing in to Postman: results stay local.
- CI job `e2e` (after `quality`): Postgres service → random secrets per run → `db:reset` → build →
  start API → Playwright → Postman. On failure it uploads the HTML report, traces and API log.

## Consequences

- Good: the exact demo is proven on every push; accessibility regressions (e.g. a too-light grey)
  fail the build. axe found 4 real contrast bugs on its first run, all fixed.
- Good: no new runtime dependency; the browser bundle is unchanged.
- Trade-off: E2E tests are slower (~40 s) and change data, so they need a fresh database each run
  and run one file at a time (`workers: 1`).
- Trade-off: axe catches roughly a third to half of accessibility problems (contrast, labels,
  roles). It can't judge whether text makes sense or a flow is usable with a screen reader;
  that still needs a person.
- Trade-off: CI installs Postman CLI from Postman's official installer at run time (one extra
  download per run). If that is ever a concern, pin a version or drop the step; the collection
  still runs locally.
