# Glossary

Two kinds of words appear in this project: **warehouse (domain)** terms and **technology** terms.

## Warehouse terms

| Term                       | Meaning                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------- |
| **WMS**                    | Warehouse Management System — software that tracks stock and directs work inside a warehouse.     |
| **Tenant / Organization**  | One client company using the system. All its data carries its `org_id`.                           |
| **SKU**                    | Stock Keeping Unit — one distinct product (e.g. `SKU-100` Cordless Drill).                        |
| **UoM**                    | Unit of Measure. v1 uses only `EA` (each).                                                        |
| **Location**               | A place stock can be: zone, aisle, rack, level, bin. Stock lives in bins.                         |
| **Bin**                    | The smallest addressable storage location, e.g. `A-01-02`.                                        |
| **Dock door**              | Where trucks load/unload, e.g. `DOCK-01`. Also a `RECEIVING` location.                            |
| **Quarantine**             | A location for stock that must not be sold (damaged, under inspection).                           |
| **Staging**                | Area where picked goods wait before being loaded/shipped.                                         |
| **ASN**                    | Advance Shipping Notice — the supplier tells us in advance what is arriving.                      |
| **Check-in**               | Recording the truck's arrival: carrier, trailer number, dock door.                                |
| **Receiving**              | Counting what actually arrived against the ASN and recording its condition.                       |
| **Discrepancy**            | Difference between expected (ASN) and received (short, over, damaged).                            |
| **Putaway**                | Moving received stock from the dock into a storage bin.                                           |
| **Home bin**               | The default storage bin for a SKU; putaway suggests it first.                                     |
| **On hand**                | Physical quantity in a location.                                                                  |
| **Allocated**              | Quantity reserved for orders but not yet picked. **Available = on hand − allocated.**             |
| **Ledger**                 | The immutable list of every stock movement (like a bank statement).                               |
| **Adjustment**             | A ledger entry that corrects stock (count variance, scrap) with a reason.                         |
| **Sales order**            | A customer's request for goods (e.g. `SO-5001`).                                                  |
| **Allocation**             | Reserving specific stock in specific bins for an order line.                                      |
| **Pick**                   | Taking allocated stock out of its bin for an order.                                               |
| **Shipment**               | The outgoing package/load, with carrier and tracking number.                                      |
| **Packing slip**           | Document in the box listing what was shipped.                                                     |
| **Cycle count**            | Counting a few locations regularly instead of shutting down for a full stock-take.                |
| **Blind count**            | Counter is not shown the expected quantity, to avoid bias.                                        |
| **Variance**               | Counted − expected. Approved variances become adjustments.                                        |
| **Task**                   | A unit of work for an operator: PUTAWAY, PICK, COUNT.                                             |
| **LPN**                    | License Plate Number — ID for a pallet/carton. Out of scope for v1.                               |
| **Lot**                    | Batch of a product (with expiry). No column yet; added with lots/expiry later.                    |
| **Available**              | On hand − allocated: what can still be promised to an order or moved.                             |
| **Movement**               | One stock change made of signed lines per bin × item; a move has two lines (−n, +n).              |
| **Adjustment reason**      | Why stock was corrected: initial stock, found, lost, damaged, count variance, data correction.    |
| **Opening stock**          | Quantities loaded at go-live (or by the demo seed) as INITIAL_STOCK adjustments.                  |
| **Reconciliation**         | Checking that SUM(ledger) equals each balance; any difference is a bug.                           |
| **Master data**            | The slow-changing records everything else points at: warehouses, locations, items, partners.      |
| **Partner**                | A supplier (sends us goods), customer (we ship to them) or both.                                  |
| **Location kind / type**   | Kind = level in the tree (ZONE…BIN). Type = what it is for (RECEIVING, STORAGE, QUARANTINE…).     |
| **Path**                   | A location's full address from the top, e.g. `A/A-01/A-01-02`.                                    |
| **Deactivate**             | Hide a record from new work but keep it for history. Master data is never deleted.                |
| **Label prefix**           | `LOC:`, `ITEM:`, `WH:`, `BP:` on a printed QR label, telling the scanner what kind of code it is. |
| **ASN line**               | One item on an ASN with its expected quantity. One line per item.                                 |
| **Receipt line**           | One counted quantity of one item in one condition, linked to the RECEIPT movement it posted.      |
| **Condition**              | GOOD (goes to the dock bin, will be put away) or DAMAGED (goes to quarantine).                    |
| **Void**                   | Undoing a receipt line by posting the opposite movement; both stay in the ledger.                 |
| **Discrepancy flags**      | SHORT (less arrived), OVER (more arrived), DAMAGED (some units damaged) per ASN line.             |
| **Complete receiving**     | Closing the count on an ASN; creates the putaway tasks for the good stock.                        |
| **Putaway task**           | "Move n × item from the dock bin to a storage bin", worked by one operator.                       |
| **Suggested bin**          | Where the system proposes to put stock: the item's home bin if it is a usable storage bin.        |
| **Override reason**        | Why the operator used another bin (full, damaged, blocked, other); required and audited.          |
| **Claim / release**        | Taking a task so nobody else works on it (Start) / giving it back to the queue (Give back).       |
| **State machine**          | The list of allowed status changes for a record, e.g. an ASN can't be Closed before it Arrived.   |
| **Sales order**            | What a customer wants shipped: header (customer, warehouse, ship-by) + one line per item.         |
| **Allocation**             | A reservation: "n units in bin X belong to order Y". Stock does not move; it is spoken for.       |
| **Allocated / available**  | Allocated = reserved units in a bin. Available = on hand − allocated: what is still free to use.  |
| **Partial allocation**     | Only part of the order could be reserved; allocate again later, or release and ship short.        |
| **Release (to picking)**   | The manager's "go": one pick task is created per allocation.                                      |
| **Pick task**              | "Take n × item from bin X to staging", confirmed by scanning the bin and the item.                |
| **Scan to confirm**        | The operator proves they are at the right bin with the right item by scanning both.               |
| **Staging**                | A bin near the dock where picked goods wait for the truck. Staged units stay reserved.            |
| **Next task**              | Ask the system for work instead of choosing; it hands out the oldest open task you may do.        |
| **Shipment**               | The record that goods left: carrier, tracking number, who, when, and the SHIP movement.           |
| **Packing slip**           | The paper in the box: ship-to address, items ordered / shipped / short.                           |
| **Short ship**             | Shipping less than ordered. v1 has no backorders: the missing units are not sent later.           |
| **Count (CC-0001)**        | One cycle count: a set of bins counted together, reviewed and approved as one.                    |
| **Count task**             | "Count bin A-01-03": blind, no item or quantity shown; one per bin per attempt.                   |
| **Expected (snapshot)**    | The system's on hand recorded at the moment the bin was counted, under a lock.                    |
| **Review**                 | The state after the last bin is counted: a manager sees variances and decides.                    |
| **Recount**                | Count a bin again; the earlier attempt is kept as SUPERSEDED for history.                         |
| **Recount suggested**      | Flag on a line: difference ≥ 5 units, > 10 %, or an item found where none was expected.           |
| **Stale count**            | Stock in a counted bin changed before approval; the count no longer describes the shelf.          |
| **Separation of duties**   | Maker / checker: the person who counted a bin may not approve the count.                          |
| **Operator view (`/ops`)** | The phone screen for floor work: Next task, scan, confirm. Same task screens as the full app.     |
| **RF gun / handheld**      | The rugged handheld scanner computer warehouse staff carry; our phone screen plays that role.     |
| **Count variance**         | Adjustment reason used when an approved count corrects stock; reference = the count number.       |
| **KPI**                    | Key performance indicator: a number managers check daily (accuracy, occupancy, late orders).      |
| **Inventory accuracy**     | Bins counted with no difference ÷ bins counted (last 30 days). Good warehouses: 97–99.5 %.        |
| **Occupancy**              | Storage bins holding stock ÷ all storage bins. High occupancy slows putaway.                      |
| **Dock-to-stock time**     | Time from truck arrival to stock put away and available. Classic inbound KPI (not built yet).     |
| **Short order**            | An order that could only be partly allocated (`PARTIALLY_ALLOCATED`).                             |
| **Demo history**           | 14 days of generated movements and counts (`HIST-` references) so the dashboard has a story.      |

## Technology terms

| Term                                 | Meaning                                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| **Monorepo**                         | One Git repository holding several packages/apps.                                                      |
| **pnpm workspace**                   | pnpm's feature for linking packages in a monorepo.                                                     |
| **SPA**                              | Single-Page Application — the browser loads one HTML page and JavaScript renders all screens.          |
| **REST API**                         | HTTP endpoints organised around resources (`/asns/{id}`).                                              |
| **Middleware**                       | A function in Express's request pipeline that runs before the route handler.                           |
| **ORM**                              | Object-Relational Mapper — maps code objects/types to DB tables (Drizzle).                             |
| **Migration**                        | A versioned script that changes the database schema; applied in order.                                 |
| **Transaction**                      | A group of DB changes that succeed or fail together (ACID).                                            |
| **ACID**                             | Atomicity, Consistency, Isolation, Durability — the guarantees of a transaction.                       |
| **Row lock / `FOR UPDATE`**          | Locks rows so concurrent transactions wait instead of overwriting each other.                          |
| **Constraint**                       | A DB rule (`CHECK`, `UNIQUE`, FK) the database itself refuses to break.                                |
| **JWT**                              | JSON Web Token — signed token carrying user id, org id, role; verified without a DB call.              |
| **Refresh token**                    | Long-lived credential used only to obtain new access tokens.                                           |
| **httpOnly cookie**                  | Cookie JavaScript cannot read — protects against XSS token theft.                                      |
| **XSS / CSRF**                       | Cross-Site Scripting / Cross-Site Request Forgery — common web attacks.                                |
| **RBAC**                             | Role-Based Access Control — roles grant permissions.                                                   |
| **RLS**                              | Row-Level Security — Postgres feature that filters rows per tenant inside the DB.                      |
| **Idempotency**                      | Doing the same request twice has the same effect as once.                                              |
| **Zod**                              | TypeScript library to declare a schema once and validate data against it.                              |
| **OpenAPI**                          | Standard machine-readable description of an HTTP API.                                                  |
| **problem+json**                     | RFC 9457 standard JSON format for API errors.                                                          |
| **pino**                             | Fast structured (JSON) logger for Node.js.                                                             |
| **Correlation / request ID**         | ID attached to every log line of one request to trace it end to end.                                   |
| **Container / image**                | A packaged app + its OS libraries (Docker/Podman) that runs the same anywhere.                         |
| **CI/CD**                            | Continuous Integration / Delivery — automated test, build and deploy on every change.                  |
| **ADR**                              | Architecture Decision Record — see [`adr/`](adr/README.md).                                            |
| **Stateless service**                | Keeps no per-user memory between requests, so many copies can run behind a load balancer.              |
| **Connection pool**                  | A set of reused DB connections shared by requests.                                                     |
| **ORM / Drizzle**                    | Object-relational mapper: typed TypeScript queries that compile to SQL. Drizzle is ours.               |
| **Migration**                        | A numbered SQL file that moves the schema one step forward; the set in Git is the DB history.          |
| **Seed**                             | Script that inserts known starting data (demo org, users). Ours are idempotent.                        |
| **Idempotent (script)**              | Running it again changes nothing (`db:migrate`, `db:seed`).                                            |
| **Advisory lock**                    | An app-chosen Postgres lock (by number): migrations run one at a time; count creation per org too.     |
| **Transaction / `withTx`**           | Statements that commit together or not at all; `withTx` is our helper.                                 |
| **argon2id**                         | Slow, memory-hard password hashing algorithm (OWASP's first choice).                                   |
| **Salt**                             | Random value mixed into each password hash so equal passwords hash differently.                        |
| **Access token**                     | Our 15-minute JWT, sent as `Authorization: Bearer …`, kept in browser memory only.                     |
| **Token rotation**                   | Every refresh replaces the refresh token with a new one.                                               |
| **Token family / session**           | All refresh tokens descended from one sign-in; revoked together on reuse or logout.                    |
| **Reuse detection**                  | A rotated refresh token presented again ⇒ assumed stolen ⇒ the whole family is revoked.                |
| **SameSite cookie**                  | Cookie attribute controlling cross-site sending; `Strict` blocks CSRF.                                 |
| **Permission**                       | A `resource:action` string (e.g. `inventory:adjust`) checked by `requirePermission`.                   |
| **Membership**                       | A user's role in one organization (`memberships` table).                                               |
| **Single-flight**                    | Concurrent callers share one in-progress request instead of each sending their own.                    |
| **Web Locks API**                    | Browser API (`navigator.locks`) to coordinate work across tabs of the same site.                       |
| **Open redirect**                    | A bug where a `returnTo`-style parameter can send users to an attacker's site.                         |
| **Composite foreign key**            | An FK over several columns, e.g. `(org_id, warehouse_id)`, so a row can't point into another tenant.   |
| **Optimistic concurrency**           | Save only if the record's `version` is still the one you read; otherwise 409 `STALE_VERSION`.          |
| **Lost update**                      | Two people edit the same record; the later save silently overwrites the earlier one.                   |
| **Keyset pagination**                | "Give me rows after (code, id) X" instead of OFFSET; same speed on page 1 and page 1,000.              |
| **Cursor**                           | Opaque token for "where the last page ended"; the client passes it back unchanged.                     |
| **Savepoint**                        | A checkpoint inside a transaction you can roll back to without losing the earlier work.                |
| **Dry run**                          | Run an import for real, report the result, then roll everything back.                                  |
| **Upsert**                           | Insert if the code is new, otherwise update the existing record.                                       |
| **N+1 query**                        | Loading a list, then one more query per row; avoided with joins or sub-selects.                        |
| **Combobox**                         | A text input with a suggestion list, operable by keyboard (`role="combobox"`).                         |
| **Headless component**               | Behaviour and accessibility without styling (Radix); we add Tailwind classes.                          |
| **Append-only table**                | Rows can be inserted, never updated or deleted (enforced by a trigger). Ledger, audit log.             |
| **Double entry**                     | Recording a transfer as a minus row and a plus row that sum to zero, as in accounting.                 |
| **`FOR SHARE` / `FOR UPDATE`**       | Row locks: many transactions may share the first; the second is exclusive.                             |
| **Deadlock**                         | Two transactions each waiting for a lock the other holds; avoided by locking in a fixed order.         |
| **Idempotency key**                  | Random id the client sends with a command so a retried request takes effect only once.                 |
| **Running balance**                  | The `balance_after` column: on hand right after each ledger entry, like a bank statement.              |
| **`SKIP LOCKED`**                    | `FOR UPDATE SKIP LOCKED`: skip rows another transaction holds. Turns a table into a safe work queue.   |
| **Work queue**                       | Jobs waiting to be taken; each worker takes the next free one, never the same as another worker.       |
| **Read-then-lock**                   | Find candidates with a plain read, then lock only the rows you'll change and re-check them.            |
| **Any-of permission guard**          | `requireAnyPermission(a, b)`: the caller needs at least one; the exact check happens in the service.   |
| **Snapshot under lock**              | Read a value while holding a row lock and store it, so it is exactly what was true at that moment.     |
| **Transaction-scoped advisory lock** | `pg_advisory_xact_lock(n)`: a lock on a number, released at commit; serializes "check then insert".    |
| **Counter table**                    | `org_sequences`: one row per organization and number series, incremented by an upsert; gap-free.       |
| **Secure context**                   | A page on HTTPS or localhost. Only there may a browser open the camera (and use some other APIs).      |
| **BarcodeDetector**                  | The browser's built-in barcode / QR decoder. Chrome on Android and macOS have it; Safari doesn't.      |
| **jsQR**                             | Small JavaScript QR decoder used when BarcodeDetector is missing; downloaded only when needed.         |
| **`inputMode="none"`**               | Keeps an input focused (a scanner can still type) without opening the phone's on-screen keyboard.      |
| **Keyboard-wedge scanner**           | A barcode scanner that "types" the code plus Enter, like a keyboard. Works with any text field.        |
| **Screen Wake Lock**                 | Browser API that keeps the screen on while a task is open.                                             |
| **Web app manifest / PWA**           | A JSON file that lets "Add to Home Screen" open the site full-screen like an app.                      |
| **Service worker**                   | Background script that can cache the app for offline use. Deliberately not used yet (ADR-0025).        |
| **Paused mutation**                  | TanStack Query holds a write started while offline and sends it when the connection returns.           |
| **Draft (task)**                     | A task screen's work in progress kept in sessionStorage, with its Idempotency-Key, until done.         |
| **`ops:` variant**                   | Tailwind prefix active inside the operator view: same components, thumb-sized there.                   |
| **React context**                    | A value provided high in the component tree and read by any component below it, without props.         |
| **Role-dependent fields**            | The server leaves out fields a role may not see (e.g. expected quantity in a blind count).             |
| **Aggregate / `FILTER`**             | `sum`, `count`, `min`…; `count(*) FILTER (WHERE …)` counts only matching rows, many counters per scan. |
| **Snapshot (`REPEATABLE READ`)**     | All queries in the transaction see the database as it was at its first query: tiles always agree.      |
| **`AT TIME ZONE`**                   | Converts between an absolute instant and a local wall-clock time; how we find a warehouse's "today".   |
| **Injectable clock**                 | `now` passed in as a function, so tests can pin the time instead of depending on the real clock.       |
| **`EXPLAIN (ANALYZE, BUFFERS)`**     | Postgres shows the plan it chose for a query, with real row counts, timings and pages read.            |
| **Rollup**                           | A pre-computed summary (e.g. units per day) stored so reports don't re-add raw rows each time.         |
| **Polling**                          | The browser asks again on a timer (dashboard: every 30 s). Simple; server push is the alternative.     |
| **Screen-shaped endpoint**           | One API call that returns exactly what one screen needs, instead of many generic list calls.           |
| **Transient error**                  | A failure that passes on its own (timeout, deadlock, restart). We answer 503 + `Retry-After`.          |
| **`Retry-After`**                    | Response header: how many seconds to wait before trying again. The browser's retries obey it.          |
| **Rate limit**                       | A cap on requests per time window, per IP, per user or per sign-in target. Over it → 429.              |
| **Password spraying**                | Trying one common password against many accounts, to dodge per-account limits. Stopped per IP.         |
| **Concurrency gate**                 | Lets only N jobs run at once with a short queue; full → 503. Protects the CPU from argon2 floods.      |
| **CSP (Content Security Policy)**    | A header telling the browser which scripts, images and connections a page may use. Blunts XSS.         |
| **XSS**                              | Cross-site scripting: an attacker's script running inside our page. CSP and React escaping stop it.    |
| **Reference id (`requestId`)**       | The id of one API request, in every log line and error. Users copy it from the error panel.            |
| **E2E test**                         | End-to-end: a robot drives a real browser through the real app, API and database.                      |
| **Playwright**                       | Microsoft's browser-automation tool we use for E2E tests (Edge locally, Chromium in CI).               |
| **axe**                              | An accessibility rules engine; finds contrast, label and role problems in a rendered page.             |
| **WCAG AA**                          | The web accessibility standard level most laws require, e.g. text contrast of at least 4.5 : 1.        |
| **Skip link**                        | A hidden first link, shown on Tab, that jumps past the navigation to the main content.                 |
| **Load test**                        | Many simulated users at once, to measure speed (p50/p95/p99) and prove correctness under pressure.     |
| **p50 / p95 / p99**                  | Percentiles: 95 % of requests were faster than the p95 time. p95 shows what slow users feel.           |
| **Contract test**                    | Checks the API's outside promises (status codes, fields, headers), here with a Postman collection.     |
