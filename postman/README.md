# Postman: API contract smoke tests

`wms-api.postman_collection.json` is a black-box check of the WMS HTTP API. It sends 19
real requests and runs 89 assertions, the same way any outside client (a mobile app,
an integration partner) would see the API.

| Folder            | What it proves                                                                         |
| ----------------- | -------------------------------------------------------------------------------------- |
| 1. Health         | liveness and readiness probes answer                                                   |
| 2. Authentication | wrong password → 401, bad body → 400, sign-in returns a token + httpOnly cookie        |
| 3. Inventory      | standard page envelope, limits enforced, **ledger = balances** (reconcile)             |
| 4. Permissions    | a viewer can read stock but not the audit log, and can't adjust stock                  |
| 5. Errors         | unknown routes and bad input are RFC 9457 problem+json; browser error reports accepted |

A collection-level script also checks **every** response for an `X-Request-Id`, the
`nosniff` security header, a response time under 2 s, and (for errors) the problem+json
shape with no stack traces.

## Why Postman when we already have Vitest + Supertest?

- Supertest runs **inside** the API process (fast, used for every rule).
- Postman runs **outside**, over real HTTP, against a running server: it catches things only
  a deployed API shows (proxy, headers, cookies). The same file can later point at staging.
- Non-developers (QA, support, a client's integration team) can open it in the Postman app.

## Run it locally

It is **read-only** (never changes stock), but it needs the seed users' password of the
database the API is using. Run it only against a disposable database (`wms_test`), never
`wms_dev` with real passwords pasted into a terminal history.

```powershell
postman collection run postman/wms-api.postman_collection.json --env-var "password=<seed password>" --env-var "baseUrl=http://localhost:3001"
```

No Postman sign-in is needed. The CLI prints "Postman credentials are required for
publishing run details": that only means the results stay on your machine, which is what we
want.

## In CI

The `e2e` job in `.github/workflows/ci.yml` runs it after the Playwright tests, against the
same throwaway Postgres and the random password generated for that run.

## Scaling note

At 1–2 clients this smoke run is enough. Towards many clients you would add one collection
per module, run it against staging after each deploy (and as a scheduled monitor), and keep
example responses in the collection so it doubles as living API documentation.
