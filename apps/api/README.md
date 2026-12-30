# @wms/api

Express 5 + TypeScript REST API (modular monolith). Run with `pnpm dev` (port 3000);
tests with `pnpm test`. Details: [handbook 04](../../docs/handbook/04-backend.md).

Planned layout:

```
src/
  app.ts            builds the Express app (middleware chain, routes, error handler)
  server.ts         starts HTTP server, graceful shutdown
  config/env.ts     Zod-validated environment (fail fast)
  db/               Drizzle schema, migrations, seed scripts
  middleware/       requestId, auth, tenant scope, RBAC, validation, error handler
  lib/              logger, errors, transaction helper, ids
  modules/<domain>/ routes -> controller -> service -> repo (+ tests)
```

See [docs/architecture.md](../../docs/architecture.md).
