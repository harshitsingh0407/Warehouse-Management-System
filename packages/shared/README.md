# @wms/shared

Code used by **both** the API and the web app. Consumed as TypeScript source in dev/tests
(`development` export condition) and as compiled `dist/` in production builds.

- Zod schemas (request/response shapes) — one definition validates the form in the browser,
  validates the request on the server, and generates the OpenAPI spec.
- Shared enums / constants (ASN status, task types, error codes, permissions).
- Inferred TypeScript types (`z.infer<typeof schema>`).

Rule: no Node-only or browser-only code here; it must run in both.
