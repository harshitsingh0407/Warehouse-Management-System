import { CsvError, parse } from 'csv-parse/sync';
import { IMPORT_COLUMNS, IMPORT_MAX_ROWS, type FieldError, type ImportResource } from '@wms/shared';
import { ValidationError } from '../../../lib/errors.js';

/**
 * CSV → rows of { column: value }. Structural problems (empty file, unknown or missing
 * columns, a row with too many cells, too many rows) reject the whole file with a 400 before
 * anything touches the database. Row-level problems are found later, per row.
 *
 * Why a real CSV parser and not `split(',')`: values may contain commas, quotes and line
 * breaks inside quotes ("Drill, 18V"), and Excel adds a byte-order mark. csv-parse handles all
 * of that and reports the line where the file is broken.
 */
export interface CsvRow {
  /** Line number in the file (header = 1), used in error reports. */
  line: number;
  values: Record<string, string>;
}

export interface ParsedCsv {
  /** Canonical column names present in the header, e.g. "homeLocation". */
  columns: ReadonlySet<string>;
  rows: CsvRow[];
}

interface RecordWithInfo {
  record: string[];
  info: { lines: number };
}

function fail(errors: FieldError[]): never {
  throw new ValidationError(errors, { detail: 'The file could not be imported.' });
}

export function parseCsv(text: string, resource: ImportResource): ParsedCsv {
  let records: RecordWithInfo[];
  try {
    records = parse(text, {
      bom: true, // Excel's "CSV UTF-8" starts with an invisible BOM
      info: true, // gives the line number of every record
      skip_empty_lines: true,
      trim: true,
    }) as unknown as RecordWithInfo[];
  } catch (err) {
    if (err instanceof CsvError) {
      fail([{ path: 'body', message: `CSV format error: ${err.message}` }]);
    }
    throw err;
  }

  const [header, ...body] = records;
  if (!header) fail([{ path: 'body', message: 'The file is empty.' }]);

  // Header: match case-insensitively ("HomeLocation" = "homeLocation"), reject unknown names
  // (a typo would otherwise silently drop a column).
  const known = IMPORT_COLUMNS[resource];
  const byLower = new Map(known.map((c) => [c.name.toLowerCase(), c.name]));
  const errors: FieldError[] = [];
  const names: string[] = [];
  for (const cell of header.record) {
    const name = byLower.get(cell.toLowerCase());
    if (!name) errors.push({ path: 'line.1', message: `Unknown column "${cell}".` });
    else if (names.includes(name))
      errors.push({ path: 'line.1', message: `Column "${cell}" appears twice.` });
    names.push(name ?? cell);
  }
  for (const column of known) {
    if (column.required && !names.includes(column.name)) {
      errors.push({ path: 'line.1', message: `Required column "${column.name}" is missing.` });
    }
  }
  if (errors.length > 0) fail(errors);

  if (body.length === 0) fail([{ path: 'body', message: 'The file has a header but no rows.' }]);
  if (body.length > IMPORT_MAX_ROWS) {
    fail([
      {
        path: 'body',
        message: `The file has ${body.length} rows; the limit is ${IMPORT_MAX_ROWS}. Split it into smaller files.`,
      },
    ]);
  }

  const rows = body.map(({ record, info }) => {
    const values: Record<string, string> = {};
    names.forEach((name, i) => {
      values[name] = record[i] ?? '';
    });
    return { line: info.lines, values };
  });
  return { columns: new Set(names), rows };
}
