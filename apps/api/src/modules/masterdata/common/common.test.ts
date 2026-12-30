import { describe, expect, it } from 'vitest';
import { ValidationError } from '../../../lib/errors.js';
import { parseCsv } from '../import/csv.js';
import { diff } from './diff.js';
import { decodeCursor, encodeCursor, toPage } from '../../../lib/keyset.js';
import { escapeLike } from '../../../lib/search.js';

const ID = '01936f3e-1c2a-7b3d-9e4f-5a6b7c8d9e0f';

describe('keyset cursor', () => {
  it('round-trips and is opaque', () => {
    const cursor = encodeCursor({ code: 'A-01/02', id: ID });
    expect(cursor).not.toContain('A-01');
    expect(decodeCursor(cursor)).toEqual({ code: 'A-01/02', id: ID });
  });

  it('rejects tampered cursors with a 400, never a crash', () => {
    for (const bad of [
      '%%%',
      Buffer.from('{"x":1}').toString('base64url'),
      encodeCursor({ code: 'A', id: 'nope' }),
    ]) {
      expect(() => decodeCursor(bad)).toThrow(ValidationError);
    }
    expect(decodeCursor(undefined)).toBeUndefined();
  });

  it('toPage drops the extra row and points the cursor at the last kept row', () => {
    const rows = ['A', 'B', 'C'].map((code) => ({ code, id: ID }));
    const page = toPage(rows, 2, (r) => r);
    expect(page.data.map((r) => r.code)).toEqual(['A', 'B']);
    expect(decodeCursor(page.page.nextCursor ?? undefined)?.code).toBe('B');
    expect(toPage(rows, 3, (r) => r).page.nextCursor).toBeNull();
  });
});

describe('diff', () => {
  it('keeps only real changes; undefined = not sent; arrays compare as sets', () => {
    const current = { name: 'Drill', description: null as string | null, barcodes: ['A', 'B'] };
    expect(
      diff(current, { name: 'Drill', description: undefined, barcodes: ['B', 'A'] }).changes,
    ).toEqual({});
    const { set, changes } = diff(current, { description: 'New', barcodes: ['A'] });
    expect(set).toEqual({ description: 'New', barcodes: ['A'] });
    expect(changes.description).toEqual({ from: null, to: 'New' });
  });
});

describe('escapeLike', () => {
  it('escapes LIKE wildcards and the escape character', () => {
    expect(escapeLike('A_01%\\')).toBe('A\\_01\\%\\\\');
  });
});

describe('parseCsv', () => {
  it('maps headers case-insensitively, strips a BOM, keeps line numbers', () => {
    const parsed = parseCsv(
      '\uFEFFCODE,Name\r\nMAIN,"Main, DC"\r\n\r\nNORTH,North\r\n',
      'warehouses',
    );
    expect([...parsed.columns]).toEqual(['code', 'name']);
    expect(parsed.rows).toEqual([
      { line: 2, values: { code: 'MAIN', name: 'Main, DC' } },
      { line: 4, values: { code: 'NORTH', name: 'North' } },
    ]);
  });

  it('rejects empty files, duplicate or unknown columns', () => {
    expect(() => parseCsv('', 'warehouses')).toThrow(ValidationError);
    expect(() => parseCsv('code,name\n', 'warehouses')).toThrow(/no rows|could not/);
    expect(() => parseCsv('code,name,code\nA,B,C\n', 'warehouses')).toThrow(ValidationError);
  });
});
