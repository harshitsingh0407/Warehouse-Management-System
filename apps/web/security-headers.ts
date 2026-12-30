/**
 * HTTP security headers for the web app's HTML and assets (Phase 10, ADR-0028).
 *
 * ONE source of truth, used by:
 *  - `vite preview` (vite.config.ts), so the policy is exercised by the browser tests;
 *  - nginx (nginx-security-headers.conf), copied by hand: a unit test
 *    (src/security-headers.test.ts) fails if the two drift apart;
 *  - Netlify `_headers` in Phase 11, generated from this file.
 *
 * Not used by `vite dev`: hot reload injects inline scripts the policy would block.
 */

/**
 * Content-Security-Policy: what the page may load and from where.
 *  - script-src 'self': only our own bundled scripts. An attacker who sneaks `<script>` or an
 *    `onerror=` into a page (XSS) gets nothing to run. This is the line that matters most.
 *  - style-src 'unsafe-inline': dialog scroll-locking (Radix) and toasts (sonner) inject small
 *    <style> tags. Inline CSS can't run code; accepted trade-off, documented in ADR-0028.
 *  - img-src data: blob:: QR labels are drawn as data: URLs; camera frames as blobs.
 *  - connect-src 'self': fetch/XHR only to our own origin (the API is proxied, ADR-0007).
 *  - frame-ancestors 'none': no other site may embed us in an iframe (clickjacking).
 *  - object-src 'none', base-uri 'self', form-action 'self': close old injection tricks.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  /** Don't guess file types from content (a "picture" that is really a script). */
  'X-Content-Type-Options': 'nosniff',
  /** Older browsers' version of frame-ancestors. */
  'X-Frame-Options': 'DENY',
  /** Send only our origin, never full URLs (they contain record ids), to other sites. */
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  /** Camera only for our own pages (scanning, Phase 8); everything else off. */
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()',
  /** Don't let other sites' windows keep a handle on ours. */
  'Cross-Origin-Opener-Policy': 'same-origin',
};
