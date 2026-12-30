# ADR-0008: "Scan or enter" input instead of barcode-scanner hardware

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

There is no handheld scanner for the demo, but the flow must look and behave like a real WMS
where operators scan a location, then an item.

## Options considered

1. **Require scanner hardware** — not available.
2. **Camera QR scanning only** — works on phones, but laptops in a meeting room make it awkward.
3. **A `<CodeInput>` field** — type or paste a code and press Enter, or pick from typeahead;
   the server resolves it with `GET /api/v1/lookup?code=` and the UI confirms ("Bin A-01-02,
   Zone A"). Camera QR is a later enhancement on the same component.

## Decision

Option 3. Printable QR label sheets are generated so the codes are physical and realistic.

## Consequences

- Good: works on any device today. Real USB/Bluetooth scanners act as keyboards (they "type" the
  code and press Enter), so they work with zero code change when a client brings one.
- Every operator step validates the scanned code server-side (wrong bin → clear error), exactly
  like a hardware-scanner WMS.
