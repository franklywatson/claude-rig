/**
 * Aggregation for the replay benchmark. Everything here is pure and works on
 * per-command records, so the report never needs repo names or command text.
 */
import type { ReplayRecord } from './rtk-replay.js';

/** Claude Code truncates Bash output shown to the model at about this length. */
export const DEFAULT_OUTPUT_CAP = 30_000;
export const CHARS_PER_TOKEN = 4;

export interface FamilyStats {
  family: string;
  /** unique (command, cwd) pairs replayed */
  unique: number;
  /** corpus occurrences those pairs stand for */
  occurrences: number;
  /** share of unique commands rtk rewrote */
  rewriteRate: number;
  /** occurrence-weighted characters the model would see, capped */
  rawChars: number;
  rtkChars: number;
  savedPct: number;
  /** median per-command rtk/raw ratio over rewritten, non-empty commands */
  medianRatio: number | null;
  /** rewritten commands whose exit status differs from raw (fidelity flag) */
  exitMismatch: number;
  /** commands whose raw replay is far from what the transcript recorded */
  drifted: number;
}

export function isDrifted(r: Pick<ReplayRecord, 'recordedChars' | 'rawChars' | 'rtkChars'>, tolerance = 0.5): boolean {
  if (r.recordedChars === 0) return r.rawChars > 0 && r.rtkChars > 0;
  const near = (x: number) => Math.abs(x - r.recordedChars) / r.recordedChars <= tolerance;
  return !near(r.rawChars) && !near(r.rtkChars);
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export interface Summary {
  families: FamilyStats[];
  total: FamilyStats;
  /** records left out of the stats, by reason */
  excluded: { timedOut: number; failed: number; drifted: number };
}

/**
 * A replay whose raw command now fails (target deleted, worktree gone) says
 * nothing about rtk; it is excluded unless excludeFailed is false.
 */
export function summarize(
  records: ReplayRecord[],
  opts: { cap?: number; excludeDrifted?: boolean; excludeFailed?: boolean } = {},
): Summary {
  const cap = opts.cap ?? DEFAULT_OUTPUT_CAP;
  const excludeFailed = opts.excludeFailed ?? true;
  const excluded = { timedOut: 0, failed: 0, drifted: 0 };
  const groups = new Map<string, ReplayRecord[]>();
  for (const r of records) {
    if (r.timedOut) { excluded.timedOut++; continue; }
    if (excludeFailed && r.rawExit !== 0) { excluded.failed++; continue; }
    if (opts.excludeDrifted && isDrifted(r)) { excluded.drifted++; continue; }
    const g = groups.get(r.family) ?? [];
    g.push(r);
    groups.set(r.family, g);
  }
  const stats = (family: string, rs: ReplayRecord[]): FamilyStats => {
    let raw = 0, rtk = 0, occ = 0, rewritten = 0, mismatch = 0, drifted = 0;
    const ratios: number[] = [];
    for (const r of rs) {
      const a = Math.min(r.rawChars, cap), b = Math.min(r.rtkChars, cap);
      raw += a * r.occurrences;
      rtk += b * r.occurrences;
      occ += r.occurrences;
      if (r.rtkCommand) {
        rewritten++;
        if (a > 0) ratios.push(b / a);
        if ((r.rawExit === 0) !== (r.rtkExit === 0)) mismatch++;
      }
      if (isDrifted(r)) drifted++;
    }
    return {
      family,
      unique: rs.length,
      occurrences: occ,
      rewriteRate: rs.length ? rewritten / rs.length : 0,
      rawChars: raw,
      rtkChars: rtk,
      savedPct: raw ? (1 - rtk / raw) * 100 : 0,
      medianRatio: median(ratios),
      exitMismatch: mismatch,
      drifted,
    };
  };
  const families = [...groups.entries()].map(([f, rs]) => stats(f, rs))
    .sort((a, b) => (b.rawChars - b.rtkChars) - (a.rawChars - a.rtkChars));
  return { families, total: stats('ALL', [...groups.values()].flat()), excluded };
}

export function formatTable(s: Pick<Summary, 'families' | 'total'>): string {
  const tok = (c: number) => Math.round(c / CHARS_PER_TOKEN).toLocaleString('en-US');
  const rows = [...s.families, s.total].map(f => [
    f.family, String(f.unique), String(f.occurrences), (f.rewriteRate * 100).toFixed(0) + '%',
    tok(f.rawChars), tok(f.rtkChars), f.savedPct.toFixed(1) + '%',
    f.medianRatio === null ? '-' : f.medianRatio.toFixed(2), String(f.exitMismatch), String(f.drifted),
  ]);
  const head = ['family', 'unique', 'occurrences', 'rewritten', 'raw tok', 'rtk tok', 'saved', 'median rtk/raw', 'exit mismatch', 'drifted'];
  const line = (cells: string[]) => '| ' + cells.join(' | ') + ' |';
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n');
}

export interface CoverageRow { compound: boolean; exit: number | null; occurrences: number }

/**
 * Share of all Bash calls (occurrence-weighted) that rtk would rewrite, split by
 * whether rig's router treats the command as compound — rig skips the rewrite
 * for compound commands, so that column is savings rig currently forfeits.
 */
export function rewriteCoverage(rows: CoverageRow[]) {
  const acc = { simple: { total: 0, rewritable: 0 }, compound: { total: 0, rewritable: 0 } };
  for (const r of rows) {
    const b = r.compound ? acc.compound : acc.simple;
    b.total += r.occurrences;
    if (r.exit === 0 || r.exit === 3) b.rewritable += r.occurrences;
  }
  const all = acc.simple.total + acc.compound.total;
  return {
    ...acc,
    totalCalls: all,
    /** rewritable and rig rewrites today (simple commands) */
    rigRewrites: acc.simple.rewritable,
    /** rewritable by rtk but skipped by rig's compound guard */
    forfeited: acc.compound.rewritable,
    rigRewritePct: all ? (acc.simple.rewritable / all) * 100 : 0,
    forfeitedPct: all ? (acc.compound.rewritable / all) * 100 : 0,
  };
}
