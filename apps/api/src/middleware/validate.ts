import type { RequestHandler, Response } from 'express';
import type { z } from 'zod';
import type { FieldError } from '@wms/shared';
import { ValidationError } from '../lib/errors.js';

export function zodIssuesToFieldErrors(issues: readonly z.core.$ZodIssue[]): FieldError[] {
  return issues.map((issue) => ({
    path: issue.path.map(String).join('.') || '(root)',
    message: issue.message,
  }));
}

interface Schemas {
  body?: z.ZodType;
  query?: z.ZodType;
  params?: z.ZodType;
}

export interface Validated {
  body?: unknown;
  query?: unknown;
  params?: unknown;
}

/**
 * Validate request input against Zod schemas (usually imported from @wms/shared, so the browser
 * form and the API enforce the *same* rules). All parts are checked and every problem is
 * reported together as one 400 with per-field errors.
 *
 * Parsed (coerced, defaulted, unknown-keys-stripped) values are stored on res.locals.validated;
 * controllers read them with `validated(res)` instead of trusting raw req.body/req.query.
 */
export function validate(schemas: Schemas): RequestHandler {
  return (req, res, next) => {
    const errors: FieldError[] = [];
    const out: Validated = {};

    for (const part of ['params', 'query', 'body'] as const) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(req[part]);
      if (result.success) {
        out[part] = result.data;
      } else {
        for (const e of zodIssuesToFieldErrors(result.error.issues)) {
          errors.push({ path: `${part}.${e.path}`, message: e.message });
        }
      }
    }

    if (errors.length > 0) {
      next(new ValidationError(errors));
      return;
    }
    res.locals.validated = out;
    next();
  };
}

/** Typed access to validated input inside a controller. */
export function validated<T extends Validated>(res: Response): T {
  return res.locals.validated as T;
}
