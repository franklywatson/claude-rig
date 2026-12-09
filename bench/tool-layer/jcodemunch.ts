/**
 * Pure helpers for the jcodemunch / graphify comparison: decoding jcodemunch's
 * compact #MUNCH table encoding, and sizing what the model would see from a
 * native Read versus an outline-first workflow.
 */

/** Claude Code's Read shows at most this many lines, each prefixed `<n>\t`. */
export const READ_MAX_LINES = 2000;
export const READ_MAX_LINE_CHARS = 2000;

/** Characters a full native Read of `content` puts in context (cat -n style). */
export function readToolChars(content: string): number {
  const lines = content.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  let n = 0;
  for (let i = 0; i < Math.min(lines.length, READ_MAX_LINES); i++) {
    const num = String(i + 1).padStart(6, ' ');
    n += num.length + 1 + Math.min(lines[i].length, READ_MAX_LINE_CHARS) + 1;
  }
  return n;
}

/** Split one CSV record (double-quote escaping, "" for a literal quote). */
export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

export interface MunchTable { name: string; columns: string[]; rows: Record<string, string>[] }

/**
 * Decode a #MUNCH/1 payload: `@N=value` dictionary lines, a `__tables=`
 * header (`prefix:name:col|col|...`), and rows `prefix,field,...` whose
 * fields may start with an `@N` dictionary reference. Plain JSON payloads
 * (small results) are not handled here — callers try JSON.parse first.
 */
export function parseMunch(text: string): MunchTable[] {
  const dict = new Map<string, string>();
  const tables = new Map<string, MunchTable>();
  const lines = text.split('\n');
  for (const line of lines) {
    const d = /^@(\d+)=(.*)$/.exec(line);
    if (d) { dict.set(d[1], d[2]); continue; }
    const h = /__tables=(\S+)/.exec(line);
    if (h) {
      for (const spec of h[1].split(';')) {
        const [prefix, name, cols] = spec.split(':');
        if (prefix && name && cols) tables.set(prefix, { name, columns: cols.split('|'), rows: [] });
      }
    }
  }
  const expand = (v: string) => v.replace(/^@(\d+)/, (m, k) => dict.get(k) ?? m);
  for (const line of lines) {
    const comma = line.indexOf(',');
    if (comma <= 0) continue;
    const t = tables.get(line.slice(0, comma));
    if (!t) continue;
    const fields = parseCsvLine(line.slice(comma + 1)).map(expand);
    const row: Record<string, string> = {};
    t.columns.forEach((c, i) => { row[c] = fields[i] ?? ''; });
    t.rows.push(row);
  }
  return [...tables.values()];
}

export interface SymbolSpan { kind: string; line: number; endLine: number }

const BODY_KINDS = new Set(['function', 'method', 'class', 'interface', 'type', 'struct', 'enum']);

/** Line spans of symbols with a body, from a get_file_outline payload. */
export function outlineSpans(text: string): SymbolSpan[] {
  const t = parseMunch(text).find(x => x.name === 'symbols');
  let rows: Record<string, unknown>[] = t?.rows ?? [];
  if (!t) {
    try {
      const j = JSON.parse(text);
      rows = Array.isArray(j?.symbols) ? j.symbols : [];
    } catch { rows = []; }
  }
  const spans: SymbolSpan[] = [];
  for (const r of rows) {
    const kind = String(r.kind ?? '');
    const line = Number(r.line);
    const endLine = Number(r.end_line ?? r.endLine);
    if (BODY_KINDS.has(kind) && Number.isFinite(line) && Number.isFinite(endLine) && endLine >= line) {
      spans.push({ kind, line, endLine });
    }
  }
  return spans;
}

/**
 * Characters of the median-length symbol body (by lines) in `content`: the
 * cost of the one get_symbol_source call an outline-first agent typically
 * makes after reading the outline. 0 when the file has no bodied symbols.
 */
export function medianSymbolChars(content: string, spans: SymbolSpan[]): number {
  if (spans.length === 0) return 0;
  const lines = content.split('\n');
  const sizes = spans.map(s => lines.slice(s.line - 1, s.endLine).join('\n').length).sort((a, b) => a - b);
  return sizes[sizes.length >> 1];
}

/** Identifier-shaped search pattern with a lowercase letter (rig's divert rule). */
export function isIdentifierPattern(p: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]{2,}$/.test(p) && /[a-z]/.test(p);
}

/** Longest indexed source root containing `path`. */
export function findRepo<T extends { root: string }>(path: string, repos: T[]): T | null {
  let best: T | null = null;
  for (const r of repos) {
    if (!r.root) continue;
    const root = r.root.endsWith('/') ? r.root : r.root + '/';
    if (path.startsWith(root) && (!best || root.length > best.root.length)) best = r;
  }
  return best;
}

/**
 * Number of result rows in a jcodemunch payload (#MUNCH tables or JSON). An
 * empty outline or search comes back as a normal, non-error result — e.g.
 * `{"symbols":[]}` for a file the index does not hold — so callers must not
 * read a tiny payload as a saving.
 */
export function resultCount(text: string): number {
  const tables = parseMunch(text);
  if (tables.length) return tables.reduce((n, t) => n + t.rows.length, 0);
  let j: unknown;
  try { j = JSON.parse(text); } catch { return 0; }
  const count = (v: unknown, depth: number): number => {
    if (Array.isArray(v)) return v.length;
    if (!v || typeof v !== 'object' || depth > 2) return 0;
    let n = 0;
    for (const x of Object.values(v as Record<string, unknown>)) n += count(x, depth + 1);
    return n;
  };
  return count(j, 0);
}

/**
 * Indices of Read calls that a later Edit/Write/MultiEdit of the same path
 * follows in the same session. Claude Code requires a Read before an Edit, so
 * an outline cannot replace those reads.
 */
export function readsBeforeEdit(calls: { tool: string; input: Record<string, unknown> }[]): Set<number> {
  const lastEdit = new Map<string, number>();
  calls.forEach((c, i) => {
    if ((c.tool === 'Edit' || c.tool === 'Write' || c.tool === 'MultiEdit') && typeof c.input.file_path === 'string') {
      lastEdit.set(c.input.file_path, i);
    }
  });
  const out = new Set<number>();
  calls.forEach((c, i) => {
    if (c.tool !== 'Read' || typeof c.input.file_path !== 'string') return;
    const e = lastEdit.get(c.input.file_path);
    if (e !== undefined && e > i) out.add(i);
  });
  return out;
}
