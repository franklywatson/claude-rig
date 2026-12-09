import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/**
 * Guards for the rtk transparent rewrite (hook.ts Step 3).
 *
 * rtk filters output for a human or agent reader: `rtk git log` caps at 10
 * commits with a custom format (50 otherwise), and `rtk diff` prints
 * "[ok] Files are identical" where diff prints nothing. That is a saving when
 * the agent reads the output, and silent data corruption when a program does:
 * a pipe into `wc`, a `$(...)` capture, a redirect into a file, or a
 * machine-readable flag such as `--porcelain`. Output read by a program never
 * reaches the context window, so skipping the rewrite there costs no tokens.
 */

/** Flags whose output is meant to be parsed. Matched per unquoted token. */
const DATA_OUTPUT_FLAG =
  /^(?:--porcelain(?:=.*)?|--pretty=t?format:.*|--format=.*|--raw|-z|--null|--numstat|--name-only|--name-status|--no-abbrev)$/;

/** Pipe consumers that only trim what the agent sees, so rtk output is still fine. */
const DISPLAY_FILTERS = new Set(['head', 'tail', 'less', 'more']);

interface Word {
  text: string;
  /** The word starts with a quote, so it is data, not a flag. */
  quoted: boolean;
}

interface Segment {
  words: Word[];
  /** Operator that ends this segment: '|', '&&', '||', ';', or '' at the end. */
  op: string;
}

interface Scan {
  segments: Segment[];
  substitution: boolean;
  stdoutToFile: boolean;
}

/** Quote-aware scan of a single-line command. Quoted text never matches. */
function scan(command: string): Scan {
  const segments: Segment[] = [];
  let words: Word[] = [];
  let text = '';
  let quoted = false;
  let inSingle = false;
  let inDouble = false;
  let substitution = false;
  let stdoutToFile = false;

  const endWord = () => {
    if (text !== '' || quoted) words.push({ text, quoted });
    text = '';
    quoted = false;
  };
  const endSegment = (op: string) => {
    endWord();
    segments.push({ words, op });
    words = [];
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      else text += ch;
      continue;
    }
    // A word is data when it starts quoted ('--raw'); a quoted value after an
    // unquoted flag name (--pretty="format:%H") is still that flag.
    if (ch === "'" && !inDouble) { inSingle = true; if (text === '') quoted = true; continue; }
    if (ch === '"') { if (!inDouble && text === '') quoted = true; inDouble = !inDouble; continue; }
    if (ch === '`' || (ch === '$' && next === '(')) { substitution = true; text += ch; continue; }
    if (inDouble) { text += ch; continue; }

    if (ch === ' ' || ch === '\t') { endWord(); continue; }
    if (ch === '|' && next === '|') { endSegment('||'); i++; continue; }
    if (ch === '&' && next === '&') { endSegment('&&'); i++; continue; }
    if (ch === '|') { endSegment('|'); if (next === '&') i++; continue; }
    if (ch === ';') { endSegment(';'); continue; }
    if (ch === '&' && next === '>') { text = '&'; continue; }
    if (ch === '>') {
      // fd before '>': only stdout (none, 1) or both (&>) count.
      const fd = quoted ? 'x' : text;
      const stdout = fd === '' || fd === '1' || fd === '&';
      if (/^\d$/.test(fd) || fd === '&') { text = ''; quoted = false; } else endWord();
      let j = i + 1;
      if (command[j] === '>') j++;
      if (command[j] === '&') { i = j; continue; } // 2>&1, >&2: fd duplication
      while (command[j] === ' ') j++;
      let target = '';
      while (j < command.length && !/[\s|;&]/.test(command[j])) target += command[j++];
      if (stdout && target !== '/dev/null') stdoutToFile = true;
      i = j - 1;
      continue;
    }
    text += ch;
  }
  endSegment('');
  return { segments, substitution, stdoutToFile };
}

function commandName(words: Word[]): string {
  const first = words.find(w => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w.text));
  return first?.text.split('/').pop() ?? '';
}

/**
 * True when a command's output is read by a program or written to a file
 * rather than shown to the agent. Callers skip the rtk rewrite for these.
 */
export function feedsProgram(command: string): boolean {
  const { segments, substitution, stdoutToFile } = scan(command);
  if (substitution || stdoutToFile) return true;
  for (const seg of segments) {
    if (seg.words.some(w => !w.quoted && DATA_OUTPUT_FLAG.test(w.text))) return true;
  }
  for (let i = 0; i < segments.length; i++) {
    if (segments[i].op !== '|') continue;
    for (let j = i + 1; j < segments.length; j++) {
      if (!DISPLAY_FILTERS.has(commandName(segments[j].words))) return true;
      if (segments[j].op !== '|') break;
    }
  }
  return false;
}

export type BinaryOnPathFn = (name: string) => boolean;

/** Look `name` up as an executable file in PATH (no shell, so functions and aliases do not count). */
export function makeBinaryOnPath(pathEnv: string = process.env.PATH ?? ''): BinaryOnPathFn {
  const dirs = pathEnv.split(delimiter).filter(Boolean);
  const memo = new Map<string, boolean>();
  return (name: string) => {
    const hit = memo.get(name);
    if (hit !== undefined) return hit;
    const found = dirs.some(dir => {
      const p = join(dir, name);
      try {
        if (!statSync(p).isFile()) return false;
        accessSync(p, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
    memo.set(name, found);
    return found;
  };
}

/**
 * `rtk rg` executes the real ripgrep binary. Where `rg` is only a shell
 * function (Claude Code's bundled ripgrep), the original command works and the
 * rewrite fails with "No such file or directory", so drop that rewrite.
 */
export function rewriteNeedsMissingBinary(rewritten: string, binaryOnPath: BinaryOnPathFn): boolean {
  return /(?:^|[\s;|&(])rtk\s+rg(?:\s|$)/.test(rewritten) && !binaryOnPath('rg');
}
