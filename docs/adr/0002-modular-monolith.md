# ADR-0002: Modular monolith with layered modules

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

A WMS has clear business domains (inbound, inventory, outbound, counts). Receiving stock must
update the ledger and balances **in the same database transaction** as the receipt itself —
otherwise a crash between two services could record a receipt with no stock, or stock with no
receipt.

## Options considered

1. **Microservices** (one service per domain) — independent scaling and deploys, but every
   cross-domain operation becomes a distributed transaction (sagas, outbox, retries), plus
   service discovery, network failures, many pipelines. Huge cost before we have scale.
2. **Unstructured monolith** — fastest at first, becomes a "big ball of mud" where any file calls
   any table.
3. **Modular monolith** — one process and one database, but code is split into modules with
   explicit boundaries; inside each module, strict layers (routes → controller → service → repo).

## Decision

Modular monolith (option 3). Modules communicate only through each other's **service** API,
never by querying another module's tables directly.

## Consequences

- Good: real ACID transactions across domains (`withTx`); one deploy; simple local dev and
  debugging; clear ownership per folder; each layer is unit-testable.
- Trade-off: the whole API scales as one unit (fine — it is stateless, so we run N copies).
- At 1,000 clients: if one module becomes a hotspot (e.g. reporting), its clean boundary lets us
  extract it into a separate service, or move it to a background worker, without a rewrite.
  This is the path Shopify, GitHub and Basecamp followed.
