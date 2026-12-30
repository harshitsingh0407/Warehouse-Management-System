# ADR-0009: Errors as RFC 9457 problem+json with stable error codes

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

The frontend, Postman tests and future integrations must react to errors reliably: show the
message next to the right form field, retry or not, display "insufficient stock". Ad-hoc
`{ error: "..." }` bodies and leaked stack traces make this impossible and are a security risk.

## Decision

- Every error response is `application/problem+json` (RFC 9457) with `type`, `title`, `status`,
  `detail`, `instance`, plus our extensions `code` (stable, SCREAMING_SNAKE_CASE), `requestId`,
  and `errors[]` for field validation failures.
- A typed error hierarchy (`AppError` and subclasses) is thrown from services; one central Express
  error handler converts it. Postgres error codes are translated to domain errors.
- Unknown errors return 500 with a generic message. Details go to logs with the `requestId`.

## Consequences

- Good: clients switch on `code`, not on English text; support can find the log line from the
  `requestId` a user reports; no internals leak.
- Error codes are part of the API contract: adding is fine, renaming is a breaking change.
