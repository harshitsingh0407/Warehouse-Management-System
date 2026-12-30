# ADR-0024: Camera scanning on the device: BarcodeDetector first, lazy-loaded jsQR fallback

- **Status:** Accepted
- **Date:** 2026-12-28
- **Builds on:** [ADR-0008](0008-manual-code-entry-instead-of-scanner.md),
  [ADR-0011](0011-dependency-supply-chain-policy.md)

## Context

ADR-0008 chose a "Scan or enter" field and promised camera QR scanning "later, on the same
component". Phase 8 delivers it for the operator view. Facts that shaped the choice:

- The web has a built-in decoder, **`BarcodeDetector`**, but only some browsers ship it: Chrome on
  Android and macOS do; **Safari on iPhone and Chrome on Windows don't**. The demo laptop is
  Windows, and clients may hold iPhones.
- Browsers open the camera only in a **secure context** (HTTPS or `localhost`). A phone opening
  the dev server as `http://192.168.x.x:5173` gets no camera at all.
- Our printed labels are **QR codes** (`LOC:A-01-02`, `ITEM:SKU-100`). Product barcodes (EAN-13)
  are printed by suppliers, not by us.

## Options considered

1. **`BarcodeDetector` only**: no dependency, but no camera on iPhone or the Windows laptop.
2. **ZXing** (`@zxing/browser`): reads QR and 1D barcodes everywhere, but roughly ten times the
   size of a QR-only decoder, for barcodes the demo doesn't need.
3. **`BarcodeDetector` when present, else jsQR**: jsQR is a small, dependency-free pure-JS QR
   decoder (1.4.0, Apache-2.0, no install scripts), loaded with `import()` only when the camera
   opens.
4. **Decode on the server** (upload frames): pointless traffic, latency and privacy cost.

## Decision

Option 3. `createFrameDecoder()` (`features/scan/qr-decoder.ts`) prefers the native detector
(which also reads EAN-13 / Code 128 where the platform supports them) and falls back to jsQR.
The `CameraScanner` dialog and jsQR are both lazy chunks: the normal app doesn't grow. A decoded
code goes to the **same `submit()`** as typing + Enter, so every screen gained the camera with
no change and the server can't tell, and doesn't need to know, how a code was entered.

The camera button appears only when `cameraSupport()` says the page may use the camera (secure
context + `getUserMedia`). Errors (permission refused, no camera, camera busy) become plain
instructions with "Type the code instead".

## Consequences

- Good: works on Android, iPhone and the Windows laptop; no image leaves the device; no server
  cost at any scale.
- Good: a keyboard-wedge scanner (USB / Bluetooth, or a rugged Android device with a built-in
  scanner) still works unchanged, also with the soft keyboard hidden (`inputMode="none"`).
- Trade-off: on browsers without `BarcodeDetector` only QR codes are read by camera; product
  barcodes still need a scanner or typing. Switching the fallback to ZXing is a one-file change.
- Trade-off: jsQR's last release is from 2021. It is a small pure function with no dependencies,
  so the risk is low; re-check it in the dependency review (Phase 10).
- Phone testing needs HTTPS: the hosted deploy (Phase 11), or a dev certificate later if needed.
