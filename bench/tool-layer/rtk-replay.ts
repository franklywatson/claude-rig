/**
 * rtk replay: run a read-only Bash command from the corpus twice — raw, and as
 * `rtk rewrite` would rewrite it — and compare what the model would see.
 *
 * Safety: only an allowlist of read-only command shapes is ever executed, with
 * no shell metacharacters (no pipes, redirects, substitutions, chaining), stdin
 * closed, and a timeout. The runner is injected so the decision logic is
 * testable without spawning processes.
 */

export type Family =
  | 'grep' | 'rg' | 'cat' | 'head' | 'tail' | 'ls' | 'find' | 'wc' | 'tree'
  | 'git-status' | 'git-log' | 'git-diff' | 'git-show' | 'git-branch';

export type Classification =
  | { ok: true; family: Family; command: string; compound: boolean }
  | { ok: false; reason: string };

const SIMPLE: ReadonlySet<string> = new Set(['grep', 'rg', 'cat', 'head', 'tail', 'ls', 'find', 'wc', 'tree']);
const GIT_SUB: ReadonlySet<string> = new Set(['status', 'log', 'diff', 'show', 'branch']);
/** read-only stream filters allowed after a pipe or as extra chained segments */
const FILTERS: ReadonlySet<string> = new Set(['head', 'tail', 'grep', 'rg', 'wc', 'sort', 'uniq', 'cut', 'tr', 'jq', 'cat', 'echo', 'true']);
const FIND_UNSAFE = /(^|\s)-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)(\s|$)/;
/** stderr redirections we strip (stderr is counted alongside stdout anyway) */
const STDERR_NOISE = /\s+2>(?:&1|\/dev\/null)(?=\s|$|[|;&])/g;

/**
 * Quote-aware split on |, ||, &&, ; — or a refusal reason when the command
 * holds anything we will not execute (redirects, substitutions, expansions,
 * background jobs, newlines).
 */
export function splitSegments(command: string): { segments: string[] } | { reason: string } {
  const segs: string[] = [];
  let cur = '';
  let q: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (q) {
      if (ch === q) q = null;
      else if (q === '"' && (ch === '$' || ch === '`' || ch === '\\')) return { reason: 'expansion' };
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === '$' || ch === '`' || ch === '\\') return { reason: 'expansion' };
    if (ch === '>' || ch === '<') return { reason: 'redirect' };
    if (ch === '\n' || ch === '\r' || ch === '(' || ch === ')' || ch === '{' || ch === '}') return { reason: 'multiline-or-group' };
    if (ch === '|' || ch === ';') {
      segs.push(cur); cur = '';
      if (command[i + 1] === '|') i++;
      continue;
    }
    if (ch === '&') {
      if (command[i + 1] !== '&') return { reason: 'background' };
      segs.push(cur); cur = ''; i++;
      continue;
    }
    cur += ch;
  }
  if (q) return { reason: 'unbalanced-quote' };
  segs.push(cur);
  const segments = segs.map(s => s.trim());
  if (segments.some(s => !s)) return { reason: 'empty-segment' };
  return { segments };
}

function classifySegment(seg: string, first: boolean): { family: Family } | { reason: string } | { filter: true } {
  const words = seg.split(/\s+/);
  const head = words[0];
  if (head === 'git') {
    let i = 1;
    while (i < words.length && words[i].startsWith('-')) i += words[i] === '-C' ? 2 : 1;
    const sub = words[i];
    if (!sub || !GIT_SUB.has(sub)) return { reason: 'git-subcommand' };
    if (sub === 'branch' && words.slice(i + 1).some(w => /^-(d|D|m|M|c|C)$|^--(delete|move|copy|set-upstream-to|unset-upstream|edit-description)/.test(w))) {
      return { reason: 'git-branch-mutation' };
    }
    if (words.some(w => w.startsWith('--output'))) return { reason: 'git-output-file' };
    return { family: ('git-' + sub) as Family };
  }
  if (head === 'tail' && words.some(w => /^-[a-zA-Z]*[fF]/.test(w) || w === '--follow')) return { reason: 'tail-follow' };
  if (SIMPLE.has(head)) {
    if (head === 'find' && FIND_UNSAFE.test(seg)) return { reason: 'find-action' };
    if (head === 'tree' && words.includes('-o')) return { reason: 'tree-output-file' };
    return { family: head as Family };
  }
  if (!first && FILTERS.has(head)) return { filter: true };
  return { reason: 'not-allowlisted' };
}

export function classifyCommand(command: string): Classification {
  const cmd = command.replace(STDERR_NOISE, '').trim();
  if (!cmd) return { ok: false, reason: 'empty' };
  const split = splitSegments(cmd);
  if ('reason' in split) return { ok: false, reason: split.reason };
  let family: Family | null = null;
  for (let i = 0; i < split.segments.length; i++) {
    const r = classifySegment(split.segments[i], i === 0);
    if ('reason' in r) return { ok: false, reason: r.reason };
    if ('family' in r && family === null) family = r.family;
  }
  if (family === null) return { ok: false, reason: 'not-allowlisted' };
  return { ok: true, family, command: cmd, compound: split.segments.length > 1 };
}

export interface RunResult {
  /** stdout + stderr, as the Bash tool would show it */
  output: string;
  exitCode: number | null;
  timedOut: boolean;
}

export type Runner = (command: string, cwd: string) => Promise<RunResult>;

export interface RewriteResult {
  /** rtk rewrite exit code: 0 auto-allow, 3 ask, 1 no equivalent, 2 deny */
  exit: number | null;
  rewritten: string | null;
}

export type Rewriter = (command: string, cwd: string) => Promise<RewriteResult>;

export interface ReplayRecord {
  family: Family;
  /** pipeline or chain (rig's router skips the rtk rewrite for these) */
  compound: boolean;
  command: string;
  cwd: string;
  occurrences: number;
  /** what the transcript recorded the model seeing (may itself be post-rtk) */
  recordedChars: number;
  rewriteExit: number | null;
  rtkCommand: string | null;
  rawChars: number;
  rtkChars: number;
  rawExit: number | null;
  rtkExit: number | null;
  timedOut: boolean;
}

const ANSI = new RegExp(String.fromCharCode(27) + '\\[[0-9;?]*[ -/]*[@-~]', 'g');
export function measure(output: string): number {
  return output.replace(ANSI, '').length;
}

export async function replayOne(
  input: { family: Family; compound: boolean; command: string; cwd: string; occurrences: number; recordedChars: number },
  run: Runner,
  rewrite: Rewriter,
): Promise<ReplayRecord> {
  const raw = await run(input.command, input.cwd);
  const rw = await rewrite(input.command, input.cwd);
  const usable = (rw.exit === 0 || rw.exit === 3) && !!rw.rewritten && rw.rewritten !== input.command;
  const rtk = usable ? await run(rw.rewritten!, input.cwd) : raw;
  return {
    ...input,
    rewriteExit: rw.exit,
    rtkCommand: usable ? rw.rewritten : null,
    rawChars: measure(raw.output),
    rtkChars: measure(rtk.output),
    rawExit: raw.exitCode,
    rtkExit: rtk.exitCode,
    timedOut: raw.timedOut || rtk.timedOut,
  };
}
