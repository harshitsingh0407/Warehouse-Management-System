# 01 — The big picture: how a web request travels

> Goal of this chapter: before touching any tool, understand **what pieces exist, where each one
> runs, and how one click becomes a row in the database and comes back as pixels.**

---

## 1. The three pieces

A modern web application like ours is three separate programs:

| Piece                      | Runs where                                  | Language                           | Our choice  | Job                                                      |
| -------------------------- | ------------------------------------------- | ---------------------------------- | ----------- | -------------------------------------------------------- |
| **Frontend (client)**      | In the user's browser                       | JavaScript (we write TypeScript)   | React SPA   | Draw screens, collect input, call the API                |
| **Backend (server / API)** | On a server (Render, or your laptop)        | JavaScript on Node.js (TypeScript) | Express API | Check who you are, apply business rules, read/write data |
| **Database**               | On a database server (Neon, or your laptop) | SQL                                | PostgreSQL  | Store data safely and enforce its rules                  |

They talk over the network:

- browser ⇄ backend: **HTTP** with **JSON** bodies (a REST API)
- backend ⇄ database: the **PostgreSQL wire protocol** carrying **SQL**

**Key idea:** the browser is untrusted. Anyone can open DevTools and send any request. So the
frontend's validation is only for user experience; **the backend must re-check everything**, and
the database is the final guard (constraints).

### Why not let the browser talk to the database directly?

Because then every user would need database credentials, and could run any SQL — read other
tenants' data, set stock to 1,000,000. The API is the gatekeeper: it exposes only the
operations the business allows ("receive 9 units against ASN-1001"), each checked for
permission and validity.

---

## 2. What a "SPA" is (and why we use one)

Old-style websites ("multi-page apps") ask the server for a fresh HTML page on every click.
A **Single-Page Application** loads one HTML file plus a JavaScript bundle once; after that,
JavaScript redraws the screen and only **data** (JSON) travels over the network.

|              | Multi-page (server-rendered) | SPA (ours)                          |
| ------------ | ---------------------------- | ----------------------------------- |
| Navigation   | Full page reload             | Instant, no reload                  |
| Server sends | HTML                         | JSON                                |
| Good for     | Content sites, SEO           | App-like tools used all day (a WMS) |
| Hosting      | App server                   | Static files on a CDN (cheap, fast) |

A WMS is a **tool**, not a marketing site: operators click through dozens of screens per hour
and SEO is irrelevant, so a SPA is the natural fit. (Frameworks like Next.js mix both models;
we don't need that complexity.)

---

## 3. Follow one click end to end

Scenario: the operator receives **9 good drills** on ASN-1001 at DOCK-01.

```mermaid
sequenceDiagram
  autonumber
  participant U as Operator (browser)
  participant R as React app
  participant P as Proxy (Vite / Netlify)
  participant A as Express API
  participant D as PostgreSQL

  U->>R: types qty 9, taps "Confirm"
  R->>R: Zod validates form (qty is a positive integer)
  R->>P: POST /api/v1/asns/{id}/receipts  (JSON, Bearer token, Idempotency-Key)
  P->>A: forwards request
  A->>A: requestId → log → security headers → rate limit
  A->>A: verify JWT → orgId, userId, role
  A->>A: requirePermission("inbound:receive")
  A->>A: Zod validates body again
  A->>D: BEGIN
  A->>D: SELECT asn … FOR UPDATE (state must be ARRIVED/RECEIVING)
  A->>D: INSERT receipt_lines
  A->>D: inventory.post(): INSERT inventory_transactions, UPSERT inventory_balances
  A->>D: INSERT audit_log
  A->>D: COMMIT
  D-->>A: ok
  A-->>R: 201 Created { receipt line JSON }
  R->>R: TanStack Query invalidates "asn" + "stock" caches → refetch
  R-->>U: screen shows "9 received, 1 remaining"
```

Things to notice:

1. **Validation happens twice** (steps 2 and 8) using the _same_ Zod schema from
   `packages/shared`. The browser check is for speed and friendliness; the server check is for
   security.
2. **Everything between BEGIN and COMMIT is one transaction.** If the server crashes after
   inserting the receipt but before updating stock, Postgres rolls _all_ of it back. You never
   get "receipt recorded, stock missing".
3. **`FOR UPDATE` locks the ASN row**, so two operators receiving on the same ASN at the same
   instant are processed one after another, not interleaved.
4. **The API returns data, not screens.** The React app decides how to show it.
5. **Every step logs with the same `requestId`**, so one failed click can be traced across
   every log line.

If anything goes wrong — invalid qty, wrong state, no permission — the API answers with a
structured error (`application/problem+json`, see [ADR-0009](../adr/0009-error-handling-problem-json.md))
and the React app shows it next to the right field.

---

## 4. HTTP in 5 minutes (what you need for this project)

An HTTP request has a **method**, a **path**, **headers** and an optional **body**:

```http
POST /api/v1/asns/0193.../receipts HTTP/1.1
Host: wms.example.com
Authorization: Bearer eyJhbGciOi...
Content-Type: application/json
Idempotency-Key: 6f1c...

{ "locationCode": "DOCK-01", "sku": "SKU-100", "qty": 9, "condition": "GOOD" }
```

The response has a **status code**, headers, and a body:

```http
HTTP/1.1 201 Created
Content-Type: application/json
X-Request-Id: 01JF...

{ "id": "0193...", "qty": 9, "condition": "GOOD" }
```

| Method | Meaning                    | Example                             |
| ------ | -------------------------- | ----------------------------------- |
| GET    | Read; no side effects      | `GET /api/v1/items?search=drill`    |
| POST   | Create / perform an action | `POST /api/v1/orders/{id}/allocate` |
| PATCH  | Partial update             | `PATCH /api/v1/items/{id}`          |
| DELETE | Remove                     | `DELETE /api/v1/locations/{id}`     |

| Status | Meaning                                                                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2xx    | Success (200 OK, 201 Created, 204 No Content)                                                                                                           |
| 4xx    | **Client** did something wrong (400 invalid, 401 not logged in, 403 not allowed, 404 not found, 409 conflict, 422 business rule, 429 too many requests) |
| 5xx    | **Server** failed (500) — always a bug or outage on our side                                                                                            |

**REST** is the convention of modelling the API as _resources_ (`/asns`, `/asns/{id}`) and
using the methods above on them. **JSON** is the text format for the data.

---

## 5. Where each piece runs in our environments

```mermaid
flowchart TB
  subgraph L["This laptop (development)"]
    B1[Browser :5173] --> V[Vite dev server :5173<br/>serves React + proxies /api]
    V --> A1[API :3000<br/>tsx watch]
    A1 --> P1[(PostgreSQL 16 service<br/>:5432 wms_dev)]
  end
  subgraph C["Production (Phase 11)"]
    B2[Client's browser] --> N[Netlify CDN<br/>static React + /api proxy]
    N --> A2[Render container<br/>API]
    A2 --> P2[(Neon Postgres 16)]
  end
```

The **shape is identical** in development and production — browser → same-origin proxy → API
→ Postgres. Only the hosts change, configured through environment variables. This is a core
enterprise principle (one of the "Twelve-Factor App" rules): _the same build runs everywhere;
configuration comes from the environment._

---

## 6. How the code is organised (a first look)

```
apps/web         React app        → what the user sees
apps/api         Express API      → rules and data access
packages/shared  Zod schemas etc. → the contract between them
```

Inside the API, a request passes through **layers**, each with one job:

```
routes → middleware (auth, validate) → controller → service → repository → database
```

- **Controller** speaks HTTP ("read this JSON, return 201").
- **Service** speaks business ("an ASN can only be received after check-in").
- **Repository** speaks SQL ("insert this row, always for this org").

Why so strict? Because each layer can then be changed and tested alone. When we later add a
mobile app or a CSV importer, they call the same **service** — the business rules exist in one
place only. Details in [04-backend.md](04-backend.md).

---

## 7. Our two non-negotiables

1. **Inventory correctness.** Stock is money. Every movement goes through one function into an
   append-only ledger ([ADR-0005](../adr/0005-append-only-inventory-ledger.md)), inside a
   transaction, protected by database constraints.
2. **Tenant isolation.** Client A must never see client B's data. Every query is filtered by the
   `org_id` taken from the login token ([ADR-0006](../adr/0006-multi-tenancy-shared-schema.md)).

Most of the "enterprise" machinery in this project exists to guarantee those two things, plus
being able to explain any problem quickly (logging, request IDs, audit log).

---

## At 1,000 clients

| Piece         | With 1–2 clients           | With 1,000 clients                                                                                                                      | Where it changes            |
| ------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Frontend      | Static files on Netlify    | Same — CDNs serve millions of users from cache                                                                                          | Nothing                     |
| API           | 1 small container          | Many identical containers behind a load balancer (works because the API is **stateless**: no user data kept in memory between requests) | Hosting config only         |
| Database      | 1 small Postgres           | Bigger instance + connection pooler + read replica for reports; ledger partitioned by month                                             | Infra + one migration       |
| Isolation     | `org_id` in code           | `org_id` + Postgres Row-Level Security                                                                                                  | Migration + repository base |
| Observability | Logs in the Render console | Central log search, metrics, tracing (OpenTelemetry), alerts                                                                            | Logger config               |

The design decisions in this chapter — stateless API, same-origin proxy, transactions, `org_id`
everywhere, config from environment — are precisely what make that growth a **configuration
change instead of a rewrite**. Full detail: [11-scaling.md](11-scaling.md).

---

### Self-check

1. Why must the API validate input even though the React form already did?
2. What would go wrong if "insert receipt" and "update stock" ran in two separate transactions?
3. Why does the browser call `/api/...` on its own origin instead of the Render URL directly?
4. Which HTTP status should "ASN is already CLOSED" return, and why not 500?
