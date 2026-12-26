/**
 * The backup format: a plain SQLite SQL dump of one pyramid (MemoryDO's
 * export/import). Plain on purpose: it's the owner's copy, for the day the
 * hosted copy or its keys are gone, so it must open with nothing but sqlite3:
 *
 *   sqlite3 pyramid.db < pyramid-2026-12-02.sql
 *
 * and load into an empty Pyramid server (/admin/import). Only the tables that
 * hold memory are dumped; the vault record and other config never are.
 */

/** The tables a dump holds, in an order that imports cleanly. */
export const DUMP_TABLES = ['models', 'observations', 'observation_tags', 'summaries', 'summary_sources', 'self_portrait', 'whole_models', 'config'] as const;

/** One SQL literal. Blobs as X'hex'. */
export function literal(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (v instanceof ArrayBuffer || v instanceof Uint8Array) {
    const b = v instanceof Uint8Array ? v : new Uint8Array(v);
    let hex = '';
    for (const x of b) hex += x.toString(16).padStart(2, '0');
    return `X'${hex}'`;
  }
  return `'${String(v).replace(/'/g, "''")}'`;
}

export function insertStatement(table: string, row: Record<string, unknown>): string {
  const cols = Object.keys(row);
  return `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(c => literal(row[c])).join(', ')});`;
}

/**
 * Split a dump into statements on semicolons outside quotes ('' is an escaped
 * quote), dropping `--` comment lines. Notes contain newlines and semicolons,
 * so a line-based split won't do.
 */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = '', inQuote = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!;
    if (!inQuote && ch === '-' && sql[i + 1] === '-' && cur.trim() === '') {
      const nl = sql.indexOf('\n', i);
      i = nl < 0 ? sql.length : nl;
      continue;
    }
    if (ch === "'") inQuote = !inQuote; // '' toggles twice: still inside
    if (ch === ';' && !inQuote) { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const INSERT = new RegExp(`^INSERT INTO (${DUMP_TABLES.join('|')}) \\(`);

/**
 * Which statements of a dump to run on import: inserts into memory tables
 * only. Everything else (the schema, BEGIN/COMMIT, PRAGMA, anything foreign)
 * is skipped: the pyramid has its own schema. From config, only the timezone.
 */
export function importable(statement: string): boolean {
  const m = INSERT.exec(statement);
  if (!m) return false;
  if (m[1] === 'config') return /VALUES \('timezone',/.test(statement);
  return true;
}
