/**
 * Corpus extraction for the tool-layer replay benchmark.
 *
 * Reads Claude Code transcripts (every *.jsonl under ~/.claude/projects) and turns them
 * into normalized tool calls plus the per-session fixed overhead that hooks
 * inject (SessionStart and per-tool additionalContext). Pure: callers pass the
 * transcript lines in, so the parsing is unit-testable without touching disk.
 */
import { isAbsolute, join, normalize } from 'node:path';

export interface ToolCall {
  session: string;
  tool: string;
  input: Record<string, unknown>;
  /** working directory recorded on the transcript entry that issued the call */
  cwd: string | null;
  /** characters of the tool_result the model actually saw (0 if never answered) */
  resultChars: number;
  isError: boolean;
}

export interface SessionOverhead {
  session: string;
  sessionStartCount: number;
  sessionStartChars: number;
  /** additionalContext injected by Pre/PostToolUse hooks (advisories) */
  advisoryCount: number;
  advisoryChars: number;
  /** advisory injections attributed to the hook that wrote them */
  advisoryBySource: Record<string, { count: number; chars: number }>;
}

/**
 * Attribute a hook additionalContext payload to its source by its text. rig's
 * own advisories carry fixed headers; jcodemunch ships its own hint hook.
 */
export function advisorySource(text: string): string {
  if (/STALE TEST WARNING/.test(text)) return 'rig:stale-test';
  if (/ZERO-DEFECT/.test(text)) return 'rig:zero-defect';
  if (/Tool Router|jcodemunch divert|\[ADVISE\]|\[BLOCK\]/.test(text)) return 'rig:router';
  if (/jCodemunch/.test(text)) return 'jcodemunch-hook';
  return 'other';
}

export interface ParsedTranscript {
  calls: ToolCall[];
  overhead: SessionOverhead;
}

/** Character length of a tool_result content payload (string or block array). */
export function resultLength(content: unknown): number {
  if (typeof content === 'string') return content.length;
  if (Array.isArray(content)) {
    let n = 0;
    for (const b of content) {
      if (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string') {
        n += ((b as { text: string }).text).length;
      }
    }
    return n;
  }
  return 0;
}

export function parseTranscript(lines: Iterable<string>, session = ''): ParsedTranscript {
  const calls: ToolCall[] = [];
  const byId = new Map<string, ToolCall>();
  const overhead: SessionOverhead = {
    session, sessionStartCount: 0, sessionStartChars: 0, advisoryCount: 0, advisoryChars: 0, advisoryBySource: {},
  };
  for (const line of lines) {
    if (!line) continue;
    let o: any;
    try { o = JSON.parse(line); } catch { continue; }
    if (!o || typeof o !== 'object') continue;
    const content = o.message?.content;
    if (o.type === 'assistant' && Array.isArray(content)) {
      for (const b of content) {
        if (b?.type !== 'tool_use' || typeof b.name !== 'string') continue;
        const call: ToolCall = {
          session,
          tool: b.name,
          input: b.input && typeof b.input === 'object' ? b.input : {},
          cwd: typeof o.cwd === 'string' ? o.cwd : null,
          resultChars: 0,
          isError: false,
        };
        calls.push(call);
        if (typeof b.id === 'string') byId.set(b.id, call);
      }
    } else if (o.type === 'user' && Array.isArray(content)) {
      for (const b of content) {
        if (b?.type !== 'tool_result') continue;
        const call = byId.get(b.tool_use_id);
        if (!call) continue;
        call.resultChars = resultLength(b.content);
        call.isError = b.is_error === true;
      }
    } else if (o.type === 'attachment' && o.attachment?.type === 'hook_additional_context') {
      const raw = o.attachment.content;
      const text = typeof raw === 'string' ? raw
        : Array.isArray(raw) ? raw.filter((x: unknown) => typeof x === 'string').join('')
        : '';
      const n = text.length;
      if (o.attachment.hookEvent === 'SessionStart') {
        overhead.sessionStartCount++;
        overhead.sessionStartChars += n;
      } else {
        overhead.advisoryCount++;
        overhead.advisoryChars += n;
        const src = advisorySource(text);
        const b = overhead.advisoryBySource[src] ?? (overhead.advisoryBySource[src] = { count: 0, chars: 0 });
        b.count++;
        b.chars += n;
      }
    }
  }
  return { calls, overhead };
}

/**
 * Peel leading `cd <dir> &&` / `cd <dir>;` prefixes off a Bash command and
 * resolve the directory against the recorded cwd. A third of the corpus's Bash
 * calls start with `cd`; without this the real command is never classified.
 */
export function splitCdPrefix(command: string, cwd: string | null, home = ''): { command: string; cwd: string | null } {
  let cmd = command.trim();
  let dir = cwd;
  const re = /^cd\s+("([^"]*)"|'([^']*)'|([^\s;&|]+))\s*(?:&&|;)\s*/;
  for (let m = re.exec(cmd); m; m = re.exec(cmd)) {
    let target = m[2] ?? m[3] ?? m[4] ?? '';
    if (target === '~' || target.startsWith('~/')) {
      if (!home) return { command: cmd, cwd: null };
      target = home + target.slice(1);
    }
    if (isAbsolute(target)) dir = normalize(target);
    else if (dir) dir = normalize(join(dir, target));
    else return { command: cmd.slice(m[0].length), cwd: null };
    cmd = cmd.slice(m[0].length);
  }
  return { command: cmd, cwd: dir };
}
