# ADR-0016: Idempotency keys for every stock-changing request

- **Status:** Accepted
- **Date:** 2026-12-28

## Context

Warehouse floors have patchy Wi-Fi. An operator taps "Confirm move", the request reaches the
server and the stock moves, but the response is lost. The app (or the operator) tries again.
Without protection the move is posted **twice**: the system now shows stock that isn't there.
Double taps and browser retries cause the same problem. A stock change must happen exactly once,
however many times its request arrives.

## Options considered

1. **Disable the button after the first tap**: helps with double taps, does nothing for a
   retry after a lost response. Only the server can tell "same request again" from "new request".
2. **Detect duplicates by content** ("same user, bin, item and quantity within 10 s"): guesses
   wrong both ways. Two genuine identical moves get rejected, and a slow retry gets accepted.
3. **Client-generated idempotency key** (as in the Stripe API and the IETF
   `Idempotency-Key` header draft): the client makes a random id once per user action and
   sends it with every attempt. The server remembers the key and the response it gave.

## Decision

Option 3, on the `idempotency_keys` table created in Phase 2.

- Every POST that changes stock **requires** an `Idempotency-Key` header. A missing key gets
  400 `IDEMPOTENCY_KEY_REQUIRED`. The web app makes one UUID per opened dialog.
- `middleware/idempotency.ts` runs after authentication, permission and validation checks, so a
  rejected request never claims a key. It **claims** the key with an INSERT that only one request
  can win, storing a SHA-256 of method + path + body.
- The service **completes** the key (status `completed`, response stored) **inside its own
  business transaction** (`RequestContext.idempotencyKey` → `completeIdempotencyKey`). Stock
  change and remembered response commit together. There is no moment where stock moved but
  a retry would move it again.
- How later requests with the same key are answered:

  | Situation                               | Response                                                    |
  | --------------------------------------- | ----------------------------------------------------------- |
  | First request completed                 | Stored response replayed, `Idempotent-Replayed: true`       |
  | Different body                          | 422 `IDEMPOTENCY_KEY_REUSED` (client bug)                   |
  | First request still running             | 409 `IDEMPOTENCY_IN_PROGRESS` with `Retry-After`            |
  | First request failed (4xx/5xx)          | Key released; the retry runs normally                       |
  | Claim older than 2 min, never completed | Reclaimed: the process died and its transaction rolled back |

- Keys are scoped per organization and expire after 24 h.

## Consequences

- Good: exactly-once stock changes over an unreliable network, with no guessing. The guarantee
  comes from the database (primary key + same-transaction completion), not from timing.
- Good: the pattern is generic. Receipts, putaway, picks and count approvals (Phases 5–7)
  mount the same middleware and call the same helper.
- Trade-off: API clients must send a key, which is documented in the contract. A missing key is
  a clear 400, not a silent risk.
- Trade-off: one extra small write per stock POST (the claim). That is negligible next to the
  posting itself.
- At 1,000 clients: the table grows with traffic, so a scheduled job will delete expired keys
  (`idempotency_keys_expires_idx` exists for this). In a multi-instance deployment nothing
  changes, because the key lives in the shared database, not in process memory.
