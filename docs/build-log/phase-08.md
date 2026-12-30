# Phase 8 — Operator view: `/ops`, camera scanning, Wi-Fi drops

- **Date:** 2026-12-28
- **Machine:** company laptop (Windows 11, Node 23.6.1, pnpm 12.31.0, PostgreSQL 16 on port 5435)
- **Commits:** none yet (by decision)

---

## 1. Goal

Until now every screen was a desktop page that happened to fit a phone. Floor staff work with one
hand, walking, often with gloves, in aisles where the Wi-Fi drops. Phase 8 gives them their own
screen without building a second app:

- **`/ops`**: a phone-first shell with one big **Next task** button (or **Continue** when a task
  is already theirs), and the existing put-away / pick / count screens, thumb-sized;
- **camera scanning** of the QR labels we already print, in every scan field, decoded on the
  device;
- **scanner habits**: a beep for a good scan, a low double beep for a wrong bin, no soft keyboard
  covering the screen, screen kept awake;
- **no lost work, no double posting** when the connection drops;
- installable ("Add to Home Screen" opens `/ops` full-screen); operators land there after sign-in.

---

## 2. What changed

### `packages/shared`

| File           | Change                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------- |
| `src/tasks.ts` | `TaskTypeSummarySchema`, `TaskSummarySchema` (types with open / in progress / mine, myTask) |

### `apps/api`

| Path                                     | Purpose                                                                                            |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `modules/tasks/task.repository.ts`       | `summarizeOpenTasks()`: one `GROUP BY type` with `count(*) FILTER (WHERE …)` for three counters    |
| `modules/tasks/task.service.ts`          | `summary(ctx)`: only `workableTypes(ctx)`, zeros filled in TASK_TYPES order, + my task in progress |
| `modules/tasks/task.routes.ts`           | `GET /tasks/summary` (work permissions), registered before `/:id`                                  |
| `modules/tasks/task-summary.int.test.ts` | **New**, 4 tests: zeros and order, mine vs others, viewer 403, tenant isolation                    |

No migration, no seed change.

### `apps/web`

| Path                                                                   | Purpose                                                                                                             |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `features/ops/ops-layout.tsx`                                          | **New.** The `/ops` shell: sticky bar, online dot, offline bar, provides task routes + scan settings, `class="ops"` |
| `features/ops/ops-home-page.tsx`                                       | **New.** Continue card, big Next task / Continue button, type chips with waiting counts (polls 15 s)                |
| `features/ops/ops-task-page.tsx`                                       | **New.** `TaskView` inside the shell + wake lock while the task is open                                             |
| `features/ops/use-wake-lock.ts`                                        | **New.** Screen Wake Lock, re-acquired when the page becomes visible                                                |
| `features/tasks/task-routes.ts`                                        | **New.** `TaskRoutesContext` (desktop / ops paths), `TASK_READ`, `TASK_WORK`                                        |
| `features/tasks/task-draft.ts`                                         | **New.** `useTaskDraft` + read / write / clear helpers (sessionStorage, keeps the Idempotency-Key)                  |
| `features/tasks/use-go-to-next-task.ts`                                | **New.** "Next task" that stays in the current shell                                                                |
| `features/tasks/task-screen-parts.tsx`                                 | **New.** `BackToTasks`, `SourceRef` (link or text), `WaitingForConnection`                                          |
| `features/tasks/pick-screen.tsx`, `putaway-screen.tsx`                 | **Split out** of `task-page.tsx`; drafts, paused state, `expectedId`, Next task after put-away                      |
| `features/tasks/task-page.tsx`                                         | Now only `TaskPage` + `TaskView` (dispatch by type)                                                                 |
| `features/counts/count-task-screen.tsx`                                | Draft (bin, counted lines, key), paused state, stacked item / quantity in `/ops`                                    |
| `features/scan/camera-support.ts`                                      | **New.** `cameraSupport(env)` (secure context + getUserMedia), `cameraErrorMessage()`                               |
| `features/scan/qr-decoder.ts`                                          | **New.** `createFrameDecoder()`: BarcodeDetector, else `import('jsqr')`                                             |
| `features/scan/camera-scanner.tsx`                                     | **New.** Full-screen viewfinder, back camera, torch, Esc / close stops the camera (lazy chunk)                      |
| `features/scan/scan-settings.ts`, `scan-feedback.ts`                   | **New.** Context (feedback, hide soft keyboard); Web Audio beep + vibration                                         |
| `features/scan/code-input.tsx`                                         | Camera button, keyboard toggle with `inputMode="none"`, `ops:` sizes                                                |
| `features/inventory/record-picker.tsx`                                 | Feedback on every result, `expectedId` → wrong-scan beep; visible change button                                     |
| `features/auth/return-to.ts`, `login-page.tsx`                         | `landingPath()`: operators → `/ops` unless returning to a page                                                      |
| `app/router.tsx`, `app/root-layout.tsx`, `features/home/home-page.tsx` | `/ops` route tree; "Operator view" nav link and home card                                                           |
| `components/ui/button.tsx`, `text-field.tsx`, `index.css`              | `@custom-variant ops`; 48 px targets inside `.ops`                                                                  |
| `lib/network.ts`                                                       | **New.** `useOnline()` (TanStack `onlineManager`), `workErrorMessage()`                                             |
| `public/manifest.webmanifest`, `public/icon.svg`, `index.html`         | **New.** Installable app, `start_url: /ops`                                                                         |
| tests                                                                  | **New:** `task-draft.test.ts`, `camera-support.test.ts`, `return-to.test.ts`, `network.test.ts` (+15)               |
| `package.json`                                                         | Dependency `jsqr` 1.4.0 (no dependencies, no install scripts, Apache-2.0; lockfile passes the policy)               |

### Docs

ADR [0024](../adr/0024-camera-scanning-on-device.md) and
[0025](../adr/0025-connection-tolerant-not-offline-first.md); handbook
[06 §14](../handbook/06-frontend.md#14-the-operator-view-one-app-two-shells-phase-8) and
[04 §16](../handbook/04-backend.md#16-a-screen-shaped-read-endpoint-phase-8); glossary,
architecture, conventions, demo script ("On the floor"), READMEs, CHANGELOG.

---

## 3. Data flow walkthrough — scan a bin with the camera, confirm offline

```mermaid
sequenceDiagram
  participant C as Camera (phone)
  participant S as CameraScanner + decoder
  participant P as RecordPicker / CodeInput
  participant Q as TanStack Query
  participant A as API
  P->>S: camera button → lazy import (dialog + jsQR if no BarcodeDetector)
  S->>C: getUserMedia({facingMode: environment})  (secure context only)
  loop every 120 ms
    S->>S: decode frame on the device
  end
  S-->>P: "LOC:A-01-02" → same submit() as typing + Enter · camera stopped
  P->>A: GET /lookup?code=LOC:A-01-02 → Bin A-01-02
  P->>P: id = task bin? beep ✓ : double beep ✗  · draft saved to sessionStorage
  Note over Q: Wi-Fi drops
  P->>Q: Confirm → mutate(complete, key from the draft)
  Q-->>P: offline → mutation PAUSED → "Waiting…" + explanation
  Note over Q: Wi-Fi back (onlineManager)
  Q->>A: POST /tasks/:id/complete · Idempotency-Key (same as before)
  A-->>Q: 200 Task DONE (or the stored answer, if this key was seen)
  Q-->>P: success → draft cleared → "Next task"
```

The operator home:

```mermaid
sequenceDiagram
  participant H as OpsHomePage
  participant A as task.service
  participant D as PostgreSQL
  H->>A: GET /tasks/summary (every 15 s)
  A->>A: workableTypes(ctx) → [PUTAWAY, PICK, COUNT] for an operator
  A->>D: SELECT type, count(*) FILTER (…) … GROUP BY type
  A->>D: my oldest IN_PROGRESS task of those types
  A-->>H: {types: [...zeros filled], myTask}
  H->>A: Next task → POST /tasks/next {type?} (SKIP LOCKED) → /ops/tasks/:id
```

---

## 4. Key concepts introduced

| Concept                                          | Where to read                                                              |
| ------------------------------------------------ | -------------------------------------------------------------------------- |
| Two shells, one set of screens (React context)   | 06 §14.1                                                                   |
| Custom Tailwind variant `ops:`                   | 06 §14.1                                                                   |
| Secure context; on-device decoding; lazy chunks  | 06 §14.2, [ADR-0024](../adr/0024-camera-scanning-on-device.md)             |
| `inputMode="none"`, keyboard-wedge scanners      | 06 §14.2, glossary                                                         |
| Drafts that keep the Idempotency-Key             | 06 §14.3, [ADR-0025](../adr/0025-connection-tolerant-not-offline-first.md) |
| Paused mutations, `onlineManager`                | 06 §14.3                                                                   |
| `count(*) FILTER (WHERE …)`, screen-shaped reads | 04 §16                                                                     |
| Web app manifest vs service worker               | 06 §14.4, ADR-0025                                                         |

---

## 5. Why this design & how it scales

- **One set of screens.** The pick screen exists once. A bug fixed on the desktop is fixed on the
  phone. The shell differences (paths, sizes, beeps) travel through context, not copies.
- **The camera is just another keyboard.** A decoded code enters through the same `submit()` as
  typing. Nothing on the server changed; every rule (wrong bin, wrong item, stale count) is still
  enforced there.
- **Connection-tolerant, not offline-first.** Stock is shared; decisions must be made online, at
  the moment. What the phone keeps is the operator's _work_ and the _key_ that makes a retry
  safe (ADR-0025).
- **Deviation from the plan:** none in scope. Small extras: "Next task" on the put-away done
  screen, and a fix for nearly invisible icon buttons in scan fields.
- **At 1,000 clients:** decoding costs the server nothing (it runs on each phone); the summary is
  one indexed `GROUP BY` per tenant, polled every 15 s per open home screen — with thousands of
  phones it would move to a short cache or server-sent events. Rugged Android scanners in kiosk
  mode, managed centrally, run the same web app; their built-in scanners type into the field.

---

## 6. How to run & verify

```powershell
pnpm install
```

```powershell
pnpm dev
```

Open http://localhost:5173 (Chrome device toolbar → a phone size looks right):

1. Sign in as `operator@…` → you land on **/ops**: "Next task", chips Put away / Pick / Count.
2. As `manager@…` in another browser (or the full app), create work: e.g. **Counts → New count**
   for A-01-03, or release SO-5001 for a pick.
3. Operator: **Next task** → the task screen, large. Type `A-01-04` in the bin field → low double
   beep and "Wrong bin". Clear it, type the right bin → high beep.
4. Press the **camera** button in a scan field (laptop webcam, allow the camera), hold a printed
   QR label from **Master data → Labels** in front of it → the field fills, the camera closes.
5. Count: add an item and quantity, **reload the page** → the list is still there.
6. DevTools → Network → **Offline**: the red bar appears; press Confirm → "Waiting…" with the
   explanation. Back **Online** → the count is sent once; Next task appears.
7. Home → **Continue** card while a task is in progress.

```powershell
pnpm check
```

### Results on 2026-12-28

**Automated checks** (`pnpm check`: typecheck, lint, format, tests):

| Package       | Tests | Notes                                                                 |
| ------------- | ----- | --------------------------------------------------------------------- |
| `@wms/shared` | 28    | unchanged                                                             |
| `@wms/web`    | 29    | +15: drafts, camera support, landing path, network error message      |
| `@wms/api`    | 165   | +4: `GET /tasks/summary` (zeros, mine vs others, viewer 403, tenants) |

**Build** (`pnpm build`): main bundle 573 kB (177 kB gzipped), up 12 kB. The camera code
loads only when the camera button is pressed: camera-scanner 4 kB, jsQR 130 kB (47.5 kB
gzipped). The `/ops` screens are their own small chunks (layout 2.4 kB, home 3.4 kB).

**Browser walkthrough** (throwaway test database, phone-sized viewport 375×812):

| Step                                                                           | Result                 |
| ------------------------------------------------------------------------------ | ---------------------- |
| Manager signs in → lands on `/` with the Operator view card                    | ✅                     |
| Manager creates count CC-0001 for bin A-01-03                                  | ✅                     |
| Operator signs in → lands on `/ops`; chips show Count 1                        | ✅                     |
| Next task → `/ops/tasks/:id` count screen                                      | ✅                     |
| Scan wrong bin A-01-04 → "Wrong bin: this is A-01-04, go to A-01-03"           | ✅                     |
| Press X → scan field focused again, next scan goes straight in                 | ✅ after a fix (below) |
| Scan A-01-03, add SKU-200 × 39, **reload** → line still there                  | ✅                     |
| Go offline → red bar; Confirm → "kept and sent automatically"                  | ✅                     |
| Back online → exactly one `POST /complete` (200) → done screen                 | ✅                     |
| Next task → "No bins waiting to be counted"; draft removed from sessionStorage | ✅                     |
| Camera button → "Camera permission was refused" + "Type the code instead"      | ✅ (message)           |
| `/ops` is exactly 375 px wide (no sideways scroll)                             | ✅                     |

**Found and fixed during the walkthrough:** after pressing X on a scanned bin or item, the
scan field came back _without focus_, so the next scan from a Bluetooth scanner went nowhere.
`RecordPicker` now remounts the field with `autoFocus` after X.

**Known, not fixed (by design):** the _desktop_ pages (for example `/scan`, New count) are
wider than a phone, so on a phone the browser zooms out and the full-screen camera dialog
there is off-centre. Phones should use `/ops`, which is phone-width. The camera itself
could not be tested in the built-in browser pane (camera access is blocked there): **try it
on your laptop webcam at `http://localhost:5173/ops`**, and on real phones after the Phase 11
HTTPS deploy.

---

## 7. Common mistakes & debugging

| Symptom                                      | Cause / fix                                                                                    |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| No camera button                             | Not a secure context (phone on `http://192.168…`) or no camera API. Use localhost / HTTPS      |
| "Camera permission was refused"              | Site camera permission blocked: lock icon in the address bar → allow the camera                |
| Camera opens but never reads a label         | Too far / glare / blurry print. Fill the frame with the QR; try the torch; print labels larger |
| A product barcode (EAN) isn't read by camera | Without BarcodeDetector (iPhone, Windows) only QR codes are read. Use a scanner or type it     |
| Phone keyboard doesn't appear                | By design in `/ops` on touch devices: tap the ⌨ button                                         |
| No beep                                      | Phone on silent, or the page hasn't had a tap yet (browsers block sound until then)            |
| "Waiting…" stays                             | The browser still reports offline. Fix the Wi-Fi; it sends by itself. Don't open a second tab  |
| A draft reappears on an old task             | It can't: drafts are cleared when the task is done or opened finished, and die with the tab    |
| `/ops` shows "No access"                     | The role can't work any task type (viewer). Use the full app                                   |

---

## 8. Self-check questions

1. Why are the task screens shared between `/` and `/ops`, and how does a screen know which
   shell it is in?
2. What does `ops:min-h-12` do, and why is it better than a second Button component?
3. Why does a phone opening `http://192.168.1.20:5173` get no camera? What fixes it?
4. Why is jsQR loaded with `import()` and not imported at the top of the file?
5. What does `inputMode="none"` keep, and what does it hide? Why does that matter for scanners?
6. Why does the draft store the Idempotency-Key? Describe what happens if it didn't.
7. What is a "paused" mutation, and who un-pauses it?
8. Why no offline mode with a queue of completions?
9. What does `count(*) FILTER (WHERE …)` save compared with three queries?
10. Why must `GET /tasks/summary` be registered before `GET /tasks/:id`?

---

## 9. What's next

**Phase 9 — Dashboard**: the landing page for managers: stock by warehouse, open work per type
(reusing the summary idea), today's movements, and inventory accuracy from approved counts.
