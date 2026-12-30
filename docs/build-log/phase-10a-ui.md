# Phase 10a — UI refresh

> **Decision record:** [ADR-0031](../adr/0031-ui-refresh-sidebar-shell-and-one-accent-colour.md).
> **Rule of the phase:** change how it _looks_, never what it _says_ or _does_. No text, route,
> permission, API call or data changed.

## 1. Goal

Make the app look finished for a client demo: simple, easy to read, and with the **important
button on each screen obvious at a glance**. The reference was a retail WMS case study
(ddi-dev.com) plus the common patterns of back-office tools: a section menu on the left, the main
"Add" action top-right of each list, status as a coloured label, a dashboard that shows the flow
of work.

### Before → after, in one table

| Problem seen on the old screens                        | What changed                                                         |
| ------------------------------------------------------ | -------------------------------------------------------------------- |
| 12 links in the top bar, wrapping onto two lines       | Left sidebar in 4 labelled groups with icons                         |
| On a phone the menu ran off-screen; no way to sign out | ☰ button opens the same menu as a drawer; Sign out at its bottom    |
| Main buttons near-black, same as the header            | Main action blue (`blue-600`); everything else white outlined        |
| Row actions (Move, Adjust…) as loud as the page action | Small secondary buttons: no shadow, lighter outline                  |
| Pale, small status pills                               | Dot + word, one colour per meaning                                   |
| Flat cards and tables                                  | Rounded cards with a soft shadow; roomier rows; sticky table header  |
| Dashboard numbers without visual anchors               | Icon chip on each KPI tile; amber edge on "Needs attention" when due |
| Plain sign-in form                                     | Centred card with the WMS mark                                       |
| Operator "Next task" in the same dark as everything    | "Next task" blue; the selected filter chip dark slate                |

## 2. What changed

**Shell**

| File                      | Change                                                                                              |
| ------------------------- | --------------------------------------------------------------------------------------------------- |
| `src/app/root-layout.tsx` | Rewritten: signed-out shell (no menu) · sidebar on ≥ 1024 px · top bar + drawer below               |
| `src/app/sidebar-nav.tsx` | **New.** Grouped links (same words and permission checks as the old top bar) + user card + Sign out |
| `src/index.css`           | `@theme` system font stack; thin scrollbars; no outline on the programmatically focused `<h1>`      |

**Shared components** (`src/components/ui/`) — every page picks these up automatically

| File                                         | Change                                                                          |
| -------------------------------------------- | ------------------------------------------------------------------------------- |
| `button.tsx`                                 | `primary` → blue; `rounded-lg`; compound variant: `secondary` + `sm` is quieter |
| `badge.tsx`                                  | Coloured dot before the word; stronger ring; `whitespace-nowrap`                |
| `data-table.tsx`                             | `rounded-xl` card + shadow; `py-3` rows; header sticky on `lg`; divider lines   |
| `page-header.tsx`                            | **New.** Back link · `<h1>` · description · actions (main action last)          |
| `text-field.tsx`, `select-field.tsx`         | `rounded-lg`, white background                                                  |
| `alert.tsx`, `error-panel.tsx`, `dialog.tsx` | rounded corners, thin tinted ring, light backdrop blur                          |

**Pages**

- `asns-page`, `orders-page`, `stock-page`, `master-data/resource-page` (all five master-data
  lists) use `PageHeader`.
- All cards (`rounded-lg border … bg-white`) → `rounded-xl … shadow-sm`; search boxes and filter
  selects → `rounded-lg` (21 files, mechanical replacement).
- `dashboard-parts.tsx` / `dashboard-page.tsx`: `KpiTile` takes `icon` + `tone`; `Panel` takes
  `highlight`.
- `login-page.tsx`: centred card + brand mark. `ops-home-page.tsx`: blue Next task.
- `import-dialog.tsx`: its file-picker label (styled like a button) follows the new primary.

## 3. Data flow walkthrough

Nothing new travels over the network. What changed is **where on screen** the existing data and
links appear:

```mermaid
flowchart LR
  A[AuthProvider<br/>session + can()] --> B{RootLayout}
  B -- no session --> C[Signed-out shell<br/>Status link + page]
  B -- session, ≥1024px --> D[Fixed sidebar<br/>SidebarNav]
  B -- session, &lt;1024px --> E[Top bar ☰ → Drawer<br/>SidebarNav]
  D --> F[main#main → Outlet → page]
  E --> F
  A -. permissions .-> G[SidebarNav groups<br/>hide links you may not use]
```

`SidebarNav` reads the same `useAuth()` the old header did. Each link carries the same `show`
condition as before (for example Inbound = master-data read **and** inbound read), so a viewer
still sees exactly the links they saw yesterday.

## 4. Key concepts

- **Visual hierarchy.** People scan a screen in order of contrast and colour. Giving exactly one
  button per area the accent colour tells the user "this is the next step" without words.
- **Design tokens, kept small.** We didn't invent a palette: Tailwind's `slate` for structure,
  `blue` as the single accent, and the status colours already used by badges. Fewer choices,
  more consistency.
- **Responsive shell.** `hidden lg:flex` shows the sidebar only on wide screens; `lg:hidden`
  shows the top bar only on narrow ones. Tailwind's `lg` = 1024 px.
- **Drawer = dialog.** A slide-in menu is, for accessibility, a modal dialog: focus moves in, Tab
  stays inside, Esc closes, focus returns to ☰. Radix Dialog does all of that; we only position it
  on the left.
- **React reconciliation and `key`.** When the session arrives, the layout switches from the
  signed-out shell to the signed-in one. Both start with the same elements, so React _reuses_ them
  — including the component that watches `<main>` for the page title — and that component kept
  watching the old, removed `<main>`. Giving each shell a different `key` tells React "this is a
  different thing, mount it fresh". The axe E2E test caught the bug (title stuck on "WMS").
- **compoundVariants (cva).** A style that applies only when two variants meet:
  `variant: 'secondary'` **and** `size: 'sm'` → quieter row action. No new variant name to learn.

## 5. Why this design & how it scales

- **Why not a component library?** MUI or Mantine would restyle everything, but bring 100+ kB, a
  second design language beside our own components, and new supply-chain risk (ADR-0011). Our
  shadcn-style components are plain files we already own; restyling eight of them restyled the
  whole app.
- **Why a sidebar?** It holds any number of sections with readable labels, groups them by job, and
  is what users of back-office software expect. A top bar tops out at about seven links.
- **At 1,000 clients:** branding per tenant (their logo, their accent) becomes a few CSS variables
  read from organization settings; `Brand`, the `primary` variant and the active link already sit
  in one place each. Pages don't change.

## 6. How to run & verify

```powershell
pnpm check
```

Expected: format, lint, typecheck pass; 214 API + 56 web + 28 shared tests pass.

```powershell
pnpm --filter @wms/web build
```

Expected: build succeeds; main chunk ≈ 649 kB (202 kB gzipped).

E2E (throwaway stack on `wms_test`, API on 3001 — see handbook 08):

```powershell
pnpm --filter @wms/web e2e
```

Expected: **15 passed**, including "every manager/operator/viewer page is accessible and titled"
and the keyboard-only test.

By eye (`pnpm dev`, then open http://localhost:5173):

1. Wide window: dark sidebar with Overview / Operations / Inventory / Admin; the current page is
   blue. Your initials, name and role at the bottom; the ↪ icon signs out.
2. Narrow the window below 1024 px (or a phone): the sidebar becomes ☰; tap it, choose a page —
   the drawer closes by itself.
3. ASN-1001: "Check in truck" is the one blue button; Edit / Cancel ASN are white.
4. Stock: "Adjust stock" blue at the top; row actions small and quiet.
5. `/ops` on a phone: big blue Next task.

## 7. Common mistakes & debugging

| Symptom                                           | Cause                                                                 | Fix                                                                   |
| ------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Tab title stays "WMS" after signing in            | Shells without distinct `key`: title watcher reused                   | Keep `key="signed-out"` / `key="signed-in"` on the two shells         |
| axe: `color-contrast` on a blue button            | Pale text (`blue-100`, `slate-300`) on `blue-600`                     | Text on `blue-600` is white                                           |
| E2E "strict mode violation: 2 elements" on a link | A second link with the same name added (e.g. "Ledger" in the sidebar) | Keep link names unique per screen; the Stock/Ledger tabs own "Ledger" |
| Sticky table header doesn't stick on a phone      | Sticky can't work inside `overflow-x: auto`                           | Expected: phones scroll the table sideways instead                    |
| Two "Main" navigations found by a screen reader   | Drawer rendered while closed, or sidebar not `hidden`                 | The drawer exists only while open; the sidebar is `hidden lg:flex`    |

## 8. Self-check questions

1. Why does the app use exactly one accent colour, and for which four things?
2. What does `compoundVariants` do in `button.tsx`, and why is it better than a new `variant`?
3. Why is the mobile menu built on a Dialog component?
4. What went wrong with the page title after sign-in, and why did a `key` fix it?
5. Why does the table header stick only on wide screens?
6. What would it take to give each client their own brand colour?

## 8b. Follow-up: the My account page

The account page was rebuilt for every role. Data still comes only from the session already in
memory (`user`, `organization`, `role`, `permissions`), so there is no new API call.

| Part            | What it shows                                                                                                                                                                           |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Profile card    | Initials avatar, name, email, role and "Signed in" badges; Email, Organization + code, Role, User ID (copy buttons); Sign out                                                           |
| Your role       | What the role is for, in one sentence                                                                                                                                                   |
| Compare roles   | Four buttons (Viewer → Admin) with "n of 18 permissions"; picking one previews its access with an amber "Previewing…" note and "Back to my access"                                      |
| Figures         | Permissions held · areas you can open · areas you can change, each with a bar                                                                                                           |
| Shortcuts       | Operator view, Members, Audit log, System status — only those your role can open                                                                                                        |
| What you can do | Six area cards: icon, access level badge, "2 of 3" bar, each permission in plain words with ✓ or 🔒; filter All / Allowed / Not allowed; "Technical names" shows `inbound:receive` etc. |

**How it is built**

- `features/account/permission-catalog.ts` holds, for every permission: its area, a plain label,
  a one-line description and a `kind` (view / work / manage). An area's access level comes from
  the kinds you hold: none → _No access_, all → _Full access_, else the highest kind (_Can
  manage_, _Hands-on_, _View only_).
- `permission-catalog.test.ts` fails if someone adds a permission to `@wms/shared` and forgets to
  explain it here, so the page can never silently drop one.
- The role preview uses `ROLE_PERMISSIONS` from `@wms/shared` — the same map the API uses — so
  the preview is always true to what that role really gets. It changes nothing on the server.
- Accessibility: buttons use `aria-pressed`; each ✓ / 🔒 has hidden "Allowed:" / "Not allowed:"
  text for screen readers; the details list keeps strict `<dt>`/`<dd>` pairs (axe flagged an
  extra wrapper on the first try, now fixed).

## 9. What's next

Phase 10b — Row-Level Security in PostgreSQL (defence in depth for tenant isolation).
