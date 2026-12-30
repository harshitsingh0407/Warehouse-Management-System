# @wms/web

React 19 + Vite single-page app. Run with `pnpm dev` (http://localhost:5173, proxies `/api`
to :3000). Details: [handbook 06](../../docs/handbook/06-frontend.md).

Planned layout:

```
src/
  app/            router, providers (TanStack Query, auth), layout, error boundary
  features/<domain>/  pages, components, hooks, API calls per domain
  features/ops/   mobile-first operator view ("Scan or enter")
  components/ui/  shadcn/ui primitives
  lib/            API client, formatting, helpers
```

See [docs/architecture.md](../../docs/architecture.md).
