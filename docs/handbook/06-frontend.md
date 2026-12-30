# 06 — Frontend: React, Vite, React Router, TanStack Query

> Sections 1–6 were written in Phase 1 (the status page). Forms, UI components, tables,
> `<CodeInput>` and the `/ops` view are added in Phases 2–3 and 8.

---

## 1. React mental model

**React** builds the UI from **components**: functions that take **props** and return markup
(JSX). When a component's **state** (or its props) changes, React calls it again and updates
only the parts of the page that differ.

```tsx
function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={toneClasses[tone]}>{children}</span>;
}
```

- **JSX** looks like HTML but is JavaScript: `className` instead of `class`, `{expression}` to
  embed values.
- **Hooks** (`useState`, `useEffect`, `useQuery`…) give function components state and side
  effects. Rules of Hooks: call them at the top level, never inside conditions (ESLint enforces).
- **One-way data flow:** data goes down via props; events go up via callbacks. Predictable.

**Why React?** Largest ecosystem and hiring pool; component model fits a dense business app with
many repeated widgets (tables, forms, badges, scan inputs). React 19 adds better form actions
and performance. Alternatives: Vue (gentler), Angular (all-in-one, heavier), Svelte (compiler).

`<StrictMode>` (in `main.tsx`) renders components twice in development to surface bugs. That's
why you see one cancelled `/api/v1/health` request in DevTools in dev — expected, not a bug.

---

## 2. Vite — dev server and bundler

[`vite.config.ts`](../../apps/web/vite.config.ts)

- **Dev:** serves source files as native ES modules; edits appear in under 100 ms with **hot
  module replacement** (component state preserved).
- **Build:** bundles, minifies and hashes files into `dist/` (`index-Bh9cWHAl.js`). Hashed names
  can be cached forever; a new deploy produces new names.
- **Plugins:** React (JSX + fast refresh) and Tailwind.

### The proxy — the most important 3 lines

```ts
server: { proxy: { '/api': { target: 'http://localhost:3000' } } }
```

The browser loads the page from `localhost:5173` and calls `localhost:5173/api/v1/health`.
Vite forwards `/api/*` to the API on port 3000. To the browser it is **one origin**, so:

- no CORS preflight requests,
- the Phase 2 refresh-token cookie is a first-party `SameSite=Strict` cookie,
- the app code contains **no API hostname** — in production Netlify proxies `/api/*` the same
  way, and in containers nginx does ([ADR-0007](../adr/0007-hosting-and-same-origin-proxy.md)).

---

## 3. App structure

```
apps/web/src/
├─ main.tsx                 mounts <App/> into #root
├─ index.css                Tailwind import
├─ app/
│  ├─ app.tsx               providers (TanStack Query) + router
│  ├─ query-client.ts       caching / retry policy
│  ├─ router.tsx            route table
│  ├─ root-layout.tsx       header + <Outlet/>
│  ├─ route-error.tsx       error boundary
│  └─ not-found-page.tsx
├─ lib/api-client.ts        fetch wrapper → ApiError
└─ features/system/         first feature: status page
   ├─ use-health.ts         TanStack Query hook
   └─ status-page.tsx       UI
```

**Feature folders** group everything about one domain (later `features/inbound`,
`features/inventory`…), so a developer working on receiving opens one folder, not five.

---

## 4. React Router — pages and error boundaries

[`router.tsx`](../../apps/web/src/app/router.tsx) maps URLs to components. `RootLayout` renders
the header and an `<Outlet/>` where the matched child page appears. `errorElement` is an
**error boundary**: if any page throws while rendering, users see "Something went wrong" (with
details in development only) instead of a blank white screen.

We use React Router **v8** (current major at build time; the plan said v7, the API we use —
`createBrowserRouter`, `RouterProvider`, `Outlet`, `Link`, `useRouteError` — is the same).

---

## 5. Server state with TanStack Query

Most "state" in a WMS is **server state**: ASNs, stock, tasks. It lives in the database; the
browser holds a _cached copy_. Managing that copy by hand (`useEffect` + `fetch` + `useState` for
data/loading/error + refetch logic) is where most frontend bugs come from. **TanStack Query**
does it for us:

```ts
export function useHealth() {
  return useQuery({
    queryKey: ['system', 'health'], // cache key
    queryFn: ({ signal }) => apiFetch('/health', { schema: HealthResponseSchema, signal }),
    refetchInterval: 10_000, // poll every 10 s
  });
}
```

It provides `data`, `error`, `isPending`, `isFetching`; de-duplicates identical requests across
components; cancels requests for unmounted components (`signal`); retries failures — but our
[`query-client.ts`](../../apps/web/src/app/query-client.ts) **never retries 4xx** (a forbidden or
invalid request won't succeed by repeating) and **never auto-retries mutations** (writes must not
double-post; Phase 4 adds Idempotency-Key for safe retries).

**Query keys** are hierarchical: after a receipt is posted we will invalidate `['inventory']`
and every stock view refreshes.

**Stale data lesson (found while testing Phase 1):** when a refetch fails, TanStack Query keeps
the last successful `data`. The status page first showed "Database: Down, uptime 14s" while the
API was unreachable — information it no longer had. The page now treats data as unknown while
there is an error. The general rule for a WMS: **never present cached data as current when the
system is telling you it can't reach the server** — operators make physical decisions from it.

---

## 6. The API client — one door to the backend

[`lib/api-client.ts`](../../apps/web/src/lib/api-client.ts):

- Always calls the same-origin `/api/v1` base.
- Parses error responses as RFC 9457 problem+json into an **`ApiError`** with `status`, `code`,
  `detail`, `requestId` and `fieldErrors` (for forms in Phase 2).
- Maps "the proxy answered 502/504 / fetch failed" to `NETWORK_ERROR` → "API unreachable".
- **Validates successful responses** with the shared Zod schema. If the API returns something
  that breaks the contract, you get a clear `INVALID_RESPONSE` error instead of
  `undefined is not an object` deep inside a component.

UI code therefore handles exactly one error type and can show the `requestId` for support.

---

## 7. Auth in the browser (Phase 2)

**Where the session lives.** [`lib/session-store.ts`](../../apps/web/src/lib/session-store.ts)
is a tiny store _outside_ React: `loading | anonymous | authenticated {session, accessToken}`.
The API client (plain TypeScript) reads the token from it; components subscribe with React's
`useSyncExternalStore` in [`useAuth()`](../../apps/web/src/features/auth/use-auth.ts), so a
silent refresh that changes the role re-renders the header immediately. The access token is
never written to localStorage ([chapter 05 §4](05-auth-rbac.md#4-our-token-design-adr-0004)).

**Lifecycle**

```
page load → AuthProvider → POST /auth/refresh (cookie) ─┬─ 200 → authenticated
                                                         └─ 401 → anonymous → /login?returnTo=…
any call → 401 TOKEN_EXPIRED → refreshAccessToken() → retry once → (fails → anonymous, expired=1)
sign-out / expiry → queryClient.clear()  (next user never sees cached data)
```

**Single-flight + Web Locks** ([`api-client.ts`](../../apps/web/src/lib/api-client.ts)):
concurrent refreshes in one tab share one promise; across tabs `navigator.locks` serialises
them, because all tabs share one refresh cookie and the server treats a reused token as theft.

**Routes** ([`router.tsx`](../../apps/web/src/app/router.tsx)): `/login` and `/status` are
public; everything else sits under a pathless **layout route** `<RequireAuth />` that renders
`<Outlet />` for signed-in users and redirects others. `<RequirePermission>` explains "No
access" instead of showing a broken page. Both are UX — the API enforces the real rules.

**Forms** ([`login-page.tsx`](../../apps/web/src/features/auth/login-page.tsx)):
React Hook Form keeps input state without re-rendering on every keystroke;
`zodResolver(LoginRequestSchema)` validates with the **same schema the API uses**, so invalid
input never leaves the browser. Server errors are mapped by their stable `code`:
`VALIDATION_FAILED` → per-field (`body.email` → `email`), `ORGANIZATION_REQUIRED` → reveal
the organization field, everything else → a form-level alert. `?returnTo=` passes through
`safeReturnTo()` so the login page can't be abused as an open redirect.

**Accessible inputs** ([`text-field.tsx`](../../apps/web/src/components/ui/text-field.tsx)):
label linked to input, `aria-invalid`, error text linked by `aria-describedby`, alerts with
`role="alert"`.

## 8. The UI kit (Phase 3)

We follow the **shadcn/ui** approach: components are plain files in **our** repo
(`src/components/ui/`), not a package we can't change. Each is small, styled with Tailwind, and
built on proven accessible primitives where behaviour is hard to get right.

| Component                  | Built on                                    | Why                                                                                          |
| -------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `Button`                   | `class-variance-authority` (variants table) | `variant` × `size` instead of ad-hoc class strings                                           |
| `Dialog`                   | Radix UI Dialog                             | Focus trap, Esc to close, focus returns to the opener, title announced by screen readers     |
| `TextField`, `SelectField` | native `<input>` / `<select>`               | Native is accessible everywhere, and phones open the OS picker (good on the warehouse floor) |
| `DataTable`, `Pager`       | plain `<table>`                             | Server does paging/filtering; the table only renders one page                                |
| `Badge`, `Alert`           | —                                           | `Alert` uses `role="alert"` for errors so they are announced                                 |
| toasts                     | `sonner`                                    | "Item SKU-100 saved" without blocking the screen                                             |

`cn()` ([`lib/utils.ts`](../../apps/web/src/lib/utils.ts)) merges class names, letting a later
Tailwind class override an earlier one (`cn('px-2', wide && 'px-6')` → `px-6`).
`components.json` lets the official shadcn CLI add more components into the same folders later.

We planned TanStack Table but didn't need it: sorting, filtering and paging happen on the
**server**, so a 70-line table component is enough. Add it when a screen needs client-side
column resizing, sorting or row selection.

## 9. List screens: server state, cursor paging, forms with server errors

One frame, [`resource-page.tsx`](../../apps/web/src/features/master-data/resource-page.tsx),
serves warehouses, locations, items and partners. Data flow for "type in the search box":

```
keystroke → useListState: search text → debounced 250 ms → q in URL (?q=drill, shareable)
  → filters changed → cursor stack reset to page 1
  → useResourceList('items', {q, isActive, cursor, limit}) → queryKey ['master-data','items','list',params]
  → cache miss → GET /api/v1/items?q=drill&limit=25 → validated by ItemListResponseSchema
  → table renders; previous page stays visible while loading (placeholderData: keepPreviousData)
Next → push page.nextCursor onto the stack → new query; Previous → pop.
```

**Saving** ([`api.ts`](../../apps/web/src/features/master-data/api.ts) `useSaveResource`):
POST for create, PATCH with `version` for edit; afterwards **every** `['master-data', …]`
query is invalidated, so all open lists refetch.

**Forms** use React Hook Form with `zodResolver(<shared schema>)`, the same schema the API
validates with. When the server still refuses (duplicate code, wrong parent, stale version),
[`applyApiError`](../../apps/web/src/lib/form-errors.ts) maps each problem+json
`errors[].path` (`body.code`) onto the matching input and shows the rest above the buttons.
The user sees "Location code "A-01-02" already exists in warehouse MAIN." right under the Code
field.

Two form details worth knowing:

- Fields that can't change after creation are shown read-only (`FixedField`) but stay in the
  form's default values, so the shared schema still validates the whole object.
- `useWatch` (not `watch()`) reads the chosen warehouse/kind to filter parent options; it is
  compatible with the React Compiler's automatic memoization (lint enforces this).

**CSV import dialog**: choose file → dry run → preview (counts + error table with line and
column) → "Import N changes" (enabled only when the preview is clean). The template download is
built in the browser from the **shared** `IMPORT_COLUMNS`, the same list the API parses with.

**Lazy routes**: master-data pages, the scan page and members load only when first visited
(`lazy: () => import(...)` in the router). The labels page and its QR library are a separate
chunk of their own.

## 10. The "scan or enter" input

[`CodeInput`](../../apps/web/src/features/scan/code-input.tsx) is the field every workflow
screen will use from Phase 5 on ([ADR-0008](../adr/0008-manual-code-entry-instead-of-scanner.md)):

- **Enter** submits the code. A hardware scanner in keyboard mode types very fast and sends
  Enter, so it works with no special code. A camera scanner (Phase 8) will call the same
  `onSubmit`.
- While a person types (2+ characters) it shows **suggestions** from
  `GET /lookup?mode=prefix`, as an accessible combobox (`role="combobox"`, ↑/↓, Enter, Esc,
  `aria-activedescendant`).
- After a submit it clears and keeps focus, ready for the next scan.

`/scan` shows what any code resolves to (type, label, detail, "by barcode", inactive) with a
link to the record. `/master-data/labels` prints QR labels whose payload is the prefixed code
(`LOC:A-01-02`); the page hides the app chrome in print (`print:hidden`).

## 11. Workflow screens (Phase 5)

Inbound and tasks are **workflows**: a record moves through states, and each screen offers only
the next sensible step.

- **Buttons follow the state machine.** The ASN detail page asks `canAsnTransition(status, …)`
  (from `@wms/shared`) and the user's permissions before showing Check in, Receive, Complete or
  Cancel. The API enforces the same rule, so a stale screen gets a clear 422, not a broken record.
- **One command hook per record**: `useAsnCommand(id)`
  ([`features/inbound/api.ts`](../../apps/web/src/features/inbound/api.ts)) sends
  check-in / receipts / void / complete / cancel with an `Idempotency-Key` and invalidates the
  ASN, the ASN list, tasks and inventory queries on success.
- **The receive panel stays open for the next scan.** After each successful receipt it clears
  the quantity, generates a **new** key (a new physical action) and keeps focus. A failed receipt
  keeps the key, so pressing Receive again is a safe retry.
- **Confirm before irreversible-looking steps.** Void is a two-step button; Complete opens a
  dialog that previews the discrepancies using the shared `discrepancyFlags()`.
- **The task screen is built for a person walking with a scanner**
  ([`task-page.tsx`](../../apps/web/src/features/tasks/task-page.tsx)): a big "Go to A-01-02",
  Start / Give back / Confirm putaway, and a scan field for the bin. When the scanned bin differs
  from the suggestion, a "Why not A-01-02?" reason select appears; the API also requires it.
- **Print**: the discrepancy report hides the app chrome in print, like the labels page.

## 12. Scan-to-confirm and work-queue screens (Phase 6)

Outbound reuses every Phase 5 idea and adds three:

- **Two scans, instant feedback, server as judge.** The pick screen
  ([`task-page.tsx`](../../apps/web/src/features/tasks/task-page.tsx), `PickScreen`) asks for
  "1. Scan bin A-01-03" and "2. Scan item SKU-200". When a scan doesn't match the task, the
  field turns red at once ("Wrong bin: this is A-01-04, go to A-01-03"). This is only
  convenience: if the request is sent anyway, the API answers 422 `WRONG_LOCATION` /
  `WRONG_ITEM` with a field path, and the same `fieldErrors` → field mapping shows it. Rule:
  **the browser may warn early, but only the server decides.**
- **"Next task" instead of choosing.** `useNextTask()`
  ([`features/tasks/api.ts`](../../apps/web/src/features/tasks/api.ts)) calls
  `POST /tasks/next` and navigates to whatever the queue hands out; `task: null` becomes a
  friendly "nothing waiting" toast. After a pick, the Done screen offers **Next task** again,
  so an operator can work the whole queue without going back to the list.
- **One screen, two task types.** `TaskPage` loads the task and renders `PickScreen` or the
  putaway screen by `task.type`. The list shows `TASK_TYPE_LABELS[t.type]` and a "For" column
  that links to the ASN or the order. The route guard accepts **either** read permission:
  `RequirePermission` now takes one permission or a list ("any of"), the web twin of the API's
  `requireAnyPermission`.
- **The order screen** ([`order-detail-page.tsx`](../../apps/web/src/features/outbound/order-detail-page.tsx))
  shows only the buttons `canOrderTransition()` and the role allow: a manager sees Allocate /
  Release / Cancel, an operator sees Ship when the order is Picked. After Allocate, the toast
  says whether everything was reserved or how much is missing.
- **Print pages with their own read model.** The packing slip
  ([`packing-slip-page.tsx`](../../apps/web/src/features/outbound/packing-slip-page.tsx)) renders
  `GET /orders/:id/packing-slip`, which already contains address lines and short quantities, so
  the page has no business logic. The header and nav use `print:hidden`, so only the slip prints.

## 13. Blind count and review screens (Phase 7)

- **A screen that knows less on purpose.** The count task screen
  ([`count-task-screen.tsx`](../../apps/web/src/features/counts/count-task-screen.tsx)) shows
  "Go to A-01-03" and nothing about what is inside. Step 1 is a bin scan; step 2 repeats "scan
  item, type quantity, Add" and builds a local list (scanning the same item again adds to its
  quantity, so counting in batches works). "Confirm: bin is empty" sends an empty list. The
  server picks the expected numbers; the screen never had them (handbook 04 §15.1).
- **Local state until submit.** The counted list lives in `useState`, not in TanStack Query: it
  is the operator's draft, not server data. One `complete` request with an Idempotency-Key sends
  it, so a retry after a dropped connection cannot count twice.
- **The review page reads the role from the data.** The count page
  ([`count-detail-page.tsx`](../../apps/web/src/features/counts/count-detail-page.tsx)) shows
  expected / counted / difference columns only when the response says `expectedVisible`. A
  viewer sees bins and counted quantities; a manager also sees differences, the "recount
  suggested" flag, tick boxes for **Recount**, and **Approve** / **Cancel**. Earlier attempts of a
  recounted bin sit in a collapsed `<details>`.
- **Errors that tell you what to do.** `COUNT_STALE`, `SELF_APPROVAL` and `INSUFFICIENT_STOCK`
  arrive as problem+json and show as a toast with the server's `detail`, which already names the
  bins or orders (e.g. "You counted A-01-02, so another manager must approve this count.").
- **Starting a count from where you are.** The stock page has a **Count** link on STORAGE and
  QUARANTINE rows; it opens `/counts?newBin=…&newBinCode=…`, and the list page opens the New count
  dialog with that bin already added as a chip. The dialog adds bins one scan at a time with the
  same `RecordPicker` as other forms; a server error on bin 2 lands on that chip
  (`locationIds.1`).
- **One task list, three types.** The Tasks page shows "Count bin A-01-03" rows with a "For"
  link to CC-0001 and a count filter chip; `TaskPage` dispatches COUNT to the count screen.

## 14. The operator view: one app, two shells (Phase 8)

`/ops` is a phone-first screen for floor staff. It is **not a second app**: the put-away, pick
and count screens are the same components as in the desktop app, shown inside a different shell.

### 14.1 A second shell, not a second copy

- **Its own route tree.** `/ops` sits next to `/` in
  [`router.tsx`](../../apps/web/src/app/router.tsx), with
  [`OpsLayout`](../../apps/web/src/features/ops/ops-layout.tsx) instead of `RootLayout`: no
  desktop navigation, just a sticky bar (online dot, name, "full app", sign out).
- **Context instead of props.** The task screens need to know "where am I?" so that "Next task"
  and "← back" stay in `/ops`. `OpsLayout` provides `TaskRoutesContext`
  ([`task-routes.ts`](../../apps/web/src/features/tasks/task-routes.ts)) with `/ops/tasks/:id`
  paths; the desktop gets the default `/tasks/:id`. Links to desktop pages (order, ASN, count)
  become plain text in `/ops`. React context is the right tool when many components deep in the
  tree need the same setting and you don't want to pass it through every level.
- **A CSS variant for touch sizes.** `@custom-variant ops (&:where(.ops, .ops *))` in
  [`index.css`](../../apps/web/src/index.css) creates an `ops:` prefix, like `hover:` or `md:`.
  `OpsLayout` puts `class="ops"` on its root, and shared components carry rules such as
  `ops:min-h-12 ops:text-base` (Button, TextField, CodeInput). Same component, 48 px targets on
  the floor, compact on the desktop.
- **The home screen is one button.** [`ops-home-page.tsx`](../../apps/web/src/features/ops/ops-home-page.tsx)
  reads `GET /tasks/summary` (work waiting per type + "my task in progress") and shows a big
  **Next task** (or **Continue** when a task is already yours), plus chips to narrow it to one
  type. It polls every 15 s so new work appears by itself.
- **Operators land there.** After sign-in `landingPath()` sends the operator role to `/ops`
  (unless they were on their way to another page); managers keep the home page and get an
  "Operator view" link.

### 14.2 Scanning on a phone

- **Camera.** `CodeInput` shows a camera button when the page may use the camera
  (`cameraSupport()`: HTTPS or localhost, and `getUserMedia`). It opens
  [`CameraScanner`](../../apps/web/src/features/scan/camera-scanner.tsx), lazy-loaded with
  `React.lazy`: neither the dialog nor the jsQR decoder is downloaded until the button is
  pressed (the build shows `jsQR-….js` as a separate 47 kB gzipped chunk). A decoded code goes to
  the same `submit()` as Enter (ADR-0024).
- **No keyboard covering the screen.** In `/ops` on a touch device
  (`matchMedia('(pointer: coarse)')`) the field uses `inputMode="none"`: it keeps focus, so a
  Bluetooth scanner can type into it, but the phone shows no soft keyboard until "⌨" is tapped.
- **Beeps.** `RecordPicker` calls `scanFeedback('ok' | 'error')` (Web Audio + vibration) when
  scan feedback is on. It takes an `expectedId`: scanning A-01-04 when the task says A-01-02 is
  announced as wrong before anything is sent; the server still decides.
- **Screen stays on.** `useWakeLock()` holds a Screen Wake Lock while a task is open.

These settings come from `ScanSettingsContext`
([`scan-settings.ts`](../../apps/web/src/features/scan/scan-settings.ts)): the desktop default
is off, `OpsLayout` turns them on. No screen has extra props.

### 14.3 Dropped connections

- **Drafts with the key.** Each task screen keeps its state in
  [`useTaskDraft`](../../apps/web/src/features/tasks/task-draft.ts): scans, counted lines and the
  Idempotency-Key, mirrored to `sessionStorage`. Reload the page in the middle of a count and the
  list is still there; press Confirm again after a lost answer and the server replays instead of
  posting twice.
- **Paused, not failed.** TanStack Query watches `navigator.onLine` through its
  `onlineManager`. Offline, queries stop refetching and a new mutation is **paused**
  (`isPaused`), then sent automatically when the network is back. The screen shows "Waiting…"
  and an explanation; `useOnline()` drives the red bar.
- **Why not a service worker?** ADR-0025: stock decisions must be made online, and app-shell
  caching is best added with the deploy pipeline.

### 14.4 Installable

`public/manifest.webmanifest` (name, icon, `start_url: /ops`, `display: standalone`) lets
"Add to Home Screen" open the operator view full-screen, without the browser's address bar. A
manifest alone does not make the app work offline; that would need a service worker (above).

## 15. The dashboard: one query, tiles, an SVG chart (Phase 9)

Managers, admins and viewers land on `/` (the dashboard); operators still land on `/ops`. The
old home page's permission chips moved to **My account** (click your name in the header).

### 15.1 One query feeds the page

`useDashboard(warehouseId)` (`features/dashboard/api.ts`) calls `GET /api/v1/dashboard` once and
every tile reads from the result. Three TanStack Query options do the freshness work:

| Option                              | Effect                                                                      |
| ----------------------------------- | --------------------------------------------------------------------------- |
| `refetchInterval: 30_000`           | Re-asks every 30 s while the page is open (paused in a background tab)      |
| `placeholderData: keepPreviousData` | Changing warehouse keeps the old numbers on screen until the new arrive     |
| `queryKey: ['dashboard', id]`       | Task screens invalidate `['dashboard']` after work, so it refreshes at once |

The header shows "Updated 12 s ago" (a `useNow` hook ticks every few seconds), a Refresh button
and, when offline, a note that the numbers may be old.

### 15.2 Tiles that are links

Each KPI tile and status row links to the page that explains the number: Units on hand → stock
for that warehouse; Inventory accuracy → closed counts; a task type → `/tasks?type=COUNT`
(the tasks page gained a validated `type` filter chip); an ASN status → the ASN list filtered by
it. A dashboard number you can't click into is a number nobody trusts.

**Needs attention** is computed in the browser by `attentionItems()` (unit-tested) from the same
response: late orders and short orders (critical), counts waiting for review, tasks waiting over
4 hours, stock in quarantine (warning). Each item has an icon _and_ words, never colour alone.

### 15.3 The chart is plain SVG

[ADR-0027](../adr/0027-hand-made-svg-chart.md): no chart library. `movements-chart.tsx` draws an
SVG with a fixed `viewBox="0 0 720 230"`, so it scales with the card width:

- `niceScale(max)` picks round ticks; each day is a column of stacked `<rect>`s, one per movement
  type, in a fixed order and fixed colour; a 2 px gap separates segments.
- Each day also has a transparent, full-height `<rect>` with `tabIndex=0` and an `aria-label`:
  hover or Tab to it shows a tooltip with that day's numbers. The target is bigger than the bar,
  so thin bars are still easy to hit.
- **Show table** swaps the chart for a table of the same numbers (for screen readers, colour
  blindness, or copying into a spreadsheet).
- Dates arrive as `YYYY-MM-DD` strings in the warehouse's calendar and are formatted **in UTC**
  (`formatDay`), so a browser in another time zone never shifts "Mon 28 Dec" to Sunday.

## 16. When things go wrong: error panel, connection banner, error reports (Phase 10)

Before Phase 10 every failure looked the same: a red box with the server's message. Now each
kind of failure gets its own words and its own way out ([ADR-0029](../adr/0029-transient-errors-and-client-error-reports.md)).

### 16.1 One function turns an error into words

`lib/error-text.ts` → `describeError(error, 'stock')` returns
`{ title, detail, retryable, requestId }`:

| What happened                    | Title the user sees                | Try again? |
| -------------------------------- | ---------------------------------- | ---------- |
| `NETWORK_ERROR` (no answer)      | Can't reach the server             | yes        |
| 503 (`DATABASE_TIMEOUT`, …)      | The server is busy                 | yes        |
| 429 `RATE_LIMITED`               | Too many requests                  | yes        |
| 403 `FORBIDDEN`                  | No access                          | no         |
| 404 `NOT_FOUND`                  | Not found                          | no         |
| `INVALID_RESPONSE` (bad payload) | Unexpected answer from the server  | yes        |
| other 5xx                        | Something went wrong on the server | yes        |
| other 4xx                        | Could not load _stock_             | no         |

`components/ui/error-panel.tsx` shows that as an `role="alert"` box, a **Try again** button only
when `retryable`, and the **reference id** (the API's `requestId`) with a Copy button. When a
user says "it broke", support asks for that id and finds the exact log line in seconds. Every
page's load error uses it (a codemod replaced 16 hand-written error boxes).

### 16.2 Retries that respect the server

`app/query-client.ts`:

- retry only transient codes (network, 503, 429); never 4xx: a 403 won't become a 200 by asking
  again;
- wait what the server's `Retry-After` header says (parsed in `api-client.ts` into
  `ApiError.retryAfterSeconds`), else 1 s, 2 s, 4 s… capped at 10 s.

### 16.3 The connection banner

When any request fails with `NETWORK_ERROR`, `lib/api-health.ts` marks the API unreachable and
`components/connection-banner.tsx` shows "Can't reach the WMS server. Retrying automatically…"
with a **Check now** button. It probes `/api/v1/health` every 5 s (502/504 from the proxy count as
down); when the API answers it hides itself and refreshes the data on screen. Any successful
request also clears it.

### 16.4 Reporting browser errors

`lib/error-reporting.ts` sends crashes to `POST /api/v1/client-errors` (handbook 04 §18.5):

- **what**: render crashes (route error boundary), uncaught errors and promise rejections, failed
  lazy chunks, unexpected API answers (5xx, invalid payload). Never 4xx or offline: those are
  expected, not bugs;
- **privacy**: the path **without query string** (it can hold search terms), the first 15 stack
  lines, no cookies (`credentials: 'omit'`);
- **volume**: the same message at most once a minute, 10 reports per page load;
- **never throws**: reporting an error must not cause another one.

A failed lazy chunk usually means a **new version was deployed** while the tab was open (old
file names are gone). The error page then says "A new version is available" with a **Reload**
button, and `main.tsx` reloads automatically once per minute on Vite's `vite:preloadError`.

## 17. Accessibility (Phase 10)

The axe tests (handbook 08 §8) and a keyboard pass drove these changes:

- **Page titles**: every page has exactly one `<h1>`; `app/route-a11y.tsx` sets
  `document.title` to `"<h1> · WMS"` after each navigation (screen readers announce the title;
  browser history and tabs become readable).
- **Focus after navigation**: in a single-page app the page changes but focus stays on the link
  you clicked, so a screen-reader user hears nothing. We move focus to the new page's `<h1>`
  (`tabIndex={-1}`, no visible ring). Not on first load, and not after 5 s (a slow page shouldn't
  steal focus while you're doing something else).
- **Skip link**: the first Tab on any page shows "Skip to main content", which jumps past the
  navigation to `<main id="main">`.
- **Colour contrast**: WCAG AA needs 4.5 : 1 for normal text. axe found grey text too light in
  four places (zero-count dashboard rows, variances, progress steps, label payloads, the ops
  hint). Rule now in [conventions](../conventions.md): text no lighter than `slate-500` on white,
  `slate-600` on `slate-50`/`slate-100`.
- **The audit page** (`features/audit/`, `/audit`, `audit:read`): filters for area, dates and
  person. The URL keeps only the person's **id**, never their name, so names don't end up in
  browser history or server logs.

## 18. Look and feel: shell, accent colour, hierarchy (Phase 10a)

Full story: [build log 10a](../build-log/phase-10a-ui.md), decision:
[ADR-0031](../adr/0031-ui-refresh-sidebar-shell-and-one-accent-colour.md).

- **The shell** (`app/root-layout.tsx`) picks one of three frames: signed out (just the page),
  wide screen (fixed dark sidebar + page), narrow screen (top bar with ☰ that opens the sidebar as
  a drawer). The menu itself is one component, `app/sidebar-nav.tsx`, used by both.
- **Hierarchy through colour.** Only four things are blue: the main action, the current menu
  item, links and focus rings. So on any screen the blue button is "what you probably want to
  do next" (Check in truck, Allocate stock, Ship, Next task). Everything else is white with an
  outline; row actions in tables are smaller and quieter still.
- **Where styling lives.** Almost all of it is in `components/ui/*` (button, badge, table,
  fields, dialog, alert, page header). Restyling those restyled every page, which is the point of
  having a UI kit: pages describe _what_ is on screen, the kit decides _how it looks_.
- **Checks that keep it honest.** The axe E2E test measured every page per role after the
  change and caught one too-pale caption on blue; the keyboard test proved the new menu still
  works without a mouse.

---

## At 1,000 clients

| Concern     | Now                                                                                                                                                         | At scale                                                                     |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Bundle size | Main bundle 568 kB (176 gz); feature pages lazy-loaded (Phase 3); camera + jsQR only on demand (Phase 8); dashboard 19 kB chunk, no chart library (Phase 9) | Split vendor libraries into a long-cached chunk; keep each screen lazy       |
| Devices     | Phone browser, camera or Bluetooth scanner (Phase 8)                                                                                                        | Rugged Android scanners in kiosk mode, managed centrally (MDM); same web app |
| Hosting     | Static files                                                                                                                                                | Same; CDNs handle any number of users                                        |
| Server load | Polling every 15 s (`/ops`), 30 s (dashboard)                                                                                                               | Longer intervals / server-sent events for live boards; caching headers       |
| Tenants     | Fixed "Acme Distribution"                                                                                                                                   | Per-tenant branding & feature flags loaded after login                       |
| Languages   | English                                                                                                                                                     | i18n library; dates/numbers formatted per locale                             |
| Errors      | Error boundary, ErrorPanel with reference id, own client-error endpoint (Phase 10)                                                                          | Error tracking (Sentry-like) with source maps and alerts, same requestId     |

---

### Self-check

1. Why does the app call `/api/v1/health` and not `http://localhost:3000/api/v1/health`?
2. What does TanStack Query give you over `useEffect` + `fetch`?
3. Why should a failed request with status 403 not be retried?
4. What would go wrong if the client did not validate API responses with the shared schema?
