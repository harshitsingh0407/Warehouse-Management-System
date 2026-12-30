# ADR-0031: UI refresh — sidebar shell, one accent colour, quiet secondary actions

- **Status:** Accepted
- **Date:** 2026-12-30
- **Builds on:** [ADR-0011](0011-dependency-supply-chain-policy.md) (no new dependencies),
  [ADR-0030](0030-e2e-and-accessibility-with-playwright-and-axe.md) (axe + E2E must stay green)

## Context

Every feature worked, but the screens looked flat. Screenshots of the throwaway test stack showed:

1. **The top bar was full.** Twelve links: "Master data", "Operator view", "Audit log" and
   "Sign out" wrapped onto two lines at 1366 px. On a phone the bar ran off the screen and Sign
   out could not be reached at all.
2. **The main action did not stand out.** Primary buttons were near-black (`slate-900`), the
   same colour as the header, so "Check in truck" or "+ New ASN" looked like decoration.
3. **Table row actions were as loud as page actions.** "History · Move · Adjust · Count" on
   every Stock row competed with "Adjust stock" at the top.
4. **Status pills were pale** and easy to miss.

The brief: "simple but looks good, highlight the areas or buttons that are more important,
don't change the content, decent and easily readable". The reference case study
(ddi-dev.com, a retail WMS) describes features, not visuals; what it does say is a main menu of
sections, the primary "Add" action at the top of each list, status filters on lists, and a
dashboard that gives "a clear picture of the workflow".

## Options considered

**Navigation**

1. **Keep the top bar, shrink the text** — still wraps as sections are added; nothing for phones.
2. **Top bar + "More" menu** — hides half the app behind a click; poor for demos.
3. **Left sidebar, grouped, with icons; a drawer on phones** — room for every section with
   labels, the usual layout for back-office tools, and scales to more sections. ✅

**Colour**

1. Keep monochrome (slate only) — calm, but nothing guides the eye.
2. Several brand colours — busy, and each one dilutes the signal.
3. **One accent (Tailwind `blue`) used for exactly four things: the main action, the current
   menu item, links and focus rings.** Everything else stays white/slate. ✅

**Building blocks**

1. A component library (MUI, Mantine, Chakra) — big download, a second design language next to
   ours, new supply-chain surface.
2. **Restyle our own shadcn-style components** (`components/ui/*`) — every page inherits the
   change, no new package. ✅

## Decision

- **Shell** (`app/root-layout.tsx` + `app/sidebar-nav.tsx`):
  - ≥ 1024 px: a fixed dark sidebar (`w-60`, `slate-900`) with four groups — Overview,
    Operations, Inventory, Admin — then the user's initials, name, organization · role, and a
    Sign out icon button.
  - < 1024 px: a slim top bar with ☰; the same `SidebarNav` opens in a Radix Dialog drawer that
    closes on navigation.
  - Signed out: no sidebar; the sign-in page is a centred card with the product mark.
  - Link words, order of permission checks and who sees what are unchanged.
- **Accent:** `primary` button = `bg-blue-600` (white text, 5.2 : 1). One primary per screen
  area; everything else `secondary` (white, outlined). `secondary` + `sm` (row actions) loses its
  shadow and gets a lighter outline.
- **Status pills:** dot + word, one meaning per colour (blue open, amber in progress / check,
  green done / OK, red damaged / failed, grey closed / inactive).
- **Surfaces:** cards `rounded-xl` + `shadow-sm`; tables roomier (`py-3`), header row sticky on
  wide screens; dialogs `rounded-xl` with a light backdrop blur; inputs `rounded-lg`.
- **Dashboard:** KPI tiles get an icon chip; "Needs attention" gets an amber edge only while it
  lists something.
- **Operator view:** "Next task" in blue (the one main action); the selected filter chip in dark
  slate so it never competes.
- **Typography:** the system font stack (Segoe UI Variable on Windows, San Francisco on Apple),
  no web font download.
- **`PageHeader`** (`components/ui/page-header.tsx`): title (the page's one `<h1>`), description,
  actions on the right. Used by the list pages with a primary action (ASNs, orders, stock, master
  data); the remaining pages already render the identical markup and move over when next edited.

## Consequences

- ✅ All twelve sections fit with labels and icons; phones get a working menu and Sign out.
- ✅ The eye lands on the next step first; demos need less pointing.
- ✅ No new dependency: lucide-react (icons) and Radix Dialog (drawer) were already installed.
- ✅ Content, routes, permissions and API untouched; all 15 E2E tests (incl. axe per role,
  keyboard-only) pass unchanged.
- ⚠️ The main JS chunk grew from 181 kB to 202 kB gzipped: the drawer's Dialog code and the
  sidebar icons now load with the shell instead of with the first page that needed them. Still
  well under a second on 4G; if it matters later, lazy-load the drawer (only phones open it).
- ⚠️ Tailwind v4's `blue-600` is brighter than v3's: a pale `blue-100` caption on it measured
  4.2 : 1 and failed axe. Rule: on `blue-600`, text is white.
- ⚠️ A sticky table header cannot work inside a sideways-scrolling box, so it is sticky on wide
  screens only; phones scroll the table sideways instead.

## At 1,000 clients

Styling lives in a handful of shared components, so a customer-specific theme (their logo and
accent colour) is a change to `Brand`, the `primary` variant and the active-link class — or, done
properly, CSS variables read from the tenant's settings. No page needs to change.
