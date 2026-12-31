# Build log

One entry per phase: what was built, how data flows through it, why it is designed that way and
how to verify it. Read alongside the [handbook](../handbook/README.md) (concepts) and
[ADRs](../adr/README.md) (decisions).

| Phase | Entry                                                          | Status                  |
| ----- | -------------------------------------------------------------- | ----------------------- |
| 0     | [Repository foundation](phase-00.md)                           | ✅ Done                 |
| 0b    | Podman check on personal laptop                                | Next (after first push) |
| 1     | [Walking skeleton](phase-01.md)                                | ✅ Done                 |
| 2     | [Schema, auth, RBAC, DB scripts](phase-02.md)                  | ✅ Done                 |
| 3     | [Master data, CSV, lookup, labels](phase-03.md)                | ✅ Done                 |
| 4     | [Inventory core: ledger, balances, moves](phase-04.md)         | ✅ Done                 |
| 5     | [Inbound: ASN, check-in, receiving, putaway](phase-05.md)      | ✅ Done                 |
| 6     | [Outbound: order, allocate, pick, ship](phase-06.md)           | ✅ Done                 |
| 7     | [Cycle counts: blind count, review, approve](phase-07.md)      | ✅ Done                 |
| 8     | [Operator view: `/ops`, camera scanning](phase-08.md)          | ✅ Done                 |
| 9     | [Dashboard: KPIs, chart, demo history](phase-09.md)            | ✅ Done                 |
| 10    | [Hardening: security, errors, a11y, E2E, load](phase-10.md)    | ✅ Done                 |
| 10a   | [UI refresh: sidebar, accent colour, cards](phase-10a-ui.md)   | ✅ Done                 |
| 11    | [Organization onboarding, members](phase-11-org-onboarding.md) | ✅ Done                 |
| 10b   | Row-Level Security                                             | Next                    |

## Template for every entry

1. **Goal** — what this phase delivers and why now.
2. **What changed** — files added/modified, grouped by purpose.
3. **Data flow walkthrough** — Mermaid diagram of the request/data path through the layers.
4. **Key concepts** — new ideas introduced, with links to handbook chapters.
5. **Why this design & how it scales** — alternatives, trade-offs, "at 1,000 clients".
6. **How to run & verify** — exact commands and expected output.
7. **Common mistakes & debugging** — symptoms → cause → fix.
8. **Self-check questions.**
9. **What's next.**
