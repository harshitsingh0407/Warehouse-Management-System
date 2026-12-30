# ADR-0025: Operator screens tolerate connection drops; no offline mode

- **Status:** Accepted
- **Date:** 2026-12-28
- **Builds on:** [ADR-0016](0016-idempotency-keys-for-stock-changes.md),
  [ADR-0021](0021-order-lifecycle-pick-tasks-and-shipping.md)

## Context

Warehouse Wi-Fi has dead spots: steel racks block the signal. An operator who loses connection
between aisles must not lose the 15 items they just counted, and must never post a pick twice
because they pressed Confirm again. At the same time, stock is shared: two people must not both
take "the last unit".

## Options considered

1. **Do nothing**: a reload or a dropped request loses the screen's work; the operator doesn't
   know whether pressing Confirm again is safe.
2. **Offline-first**: a service worker caches the app; completions are queued on the phone and
   synced later. Two offline phones could both pick the last unit and only find out at sync time;
   conflict handling for stock is hard, and real RF-gun fleets work online for this reason.
3. **Connection-tolerant**: keep work on the screen, wait for the network, retry safely.

## Decision

Option 3, built from parts we already have:

- **Drafts**: each task screen keeps its scans, counted lines and **its Idempotency-Key** in
  `sessionStorage` (`useTaskDraft`). A reload restores them; the draft is removed when the task
  is done. Keeping the key is the important part: a Confirm whose answer was lost is re-sent with
  the same key, and the server replays the stored answer instead of posting again (ADR-0016).
- **Paused mutations**: TanStack Query's default `networkMode: 'online'` doesn't start a
  mutation while the browser is offline; it marks it **paused** and sends it when the connection
  returns. The screen shows "No connection. Your confirmation is kept…".
- **Clear signals**: a red bar in the operator view while offline; a request that dies mid-flight
  says "Press Confirm again: it is safe".
- **No service worker** for now. Caching the app shell adds an update problem (old code running
  after a deploy) that is best solved together with the deploy pipeline (Phase 11).

## Consequences

- Good: no lost work, no double postings, no new infrastructure, no stock conflicts: the server
  still decides every movement, at the moment it happens.
- Trade-off: the app itself must load online (opening `/ops` with no network shows the browser's
  offline page). Once it is open, short drops are handled.
- Trade-off: `sessionStorage` is per tab: a draft does not move to another device or tab (by
  design: a half-done count shouldn't reappear somewhere else).
- At scale: rugged handheld fleets are managed by device management (kiosk mode, Wi-Fi profiles);
  the same rules apply. A service worker can be added later for faster loads without changing them.
