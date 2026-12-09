import { describe, it, expect } from 'vitest';
import { parseTranscript, splitCdPrefix, resultLength, advisorySource } from '../../bench/tool-layer/corpus.js';
import { classifyCommand, replayOne, measure, type Runner, type Rewriter } from '../../bench/tool-layer/rtk-replay.js';
import { summarize, isDrifted, formatTable, rewriteCoverage } from '../../bench/tool-layer/report.js';
import { splitSegments } from '../../bench/tool-layer/rtk-replay.js';
import type { ReplayRecord } from '../../bench/tool-layer/rtk-replay.js';

const J = (o: unknown) => JSON.stringify(o);

describe('parseTranscript', () => {
  const lines = [
    J({ type: 'assistant', cwd: '/r', message: { content: [
      { type: 'text', text: 'hi' },
      { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/r/a.ts' } },
    ] } }),
    'not json',
    J({ type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 't1', content: 'abc' },
      { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: '12345' }], is_error: true },
      { type: 'tool_result', tool_use_id: 'unknown', content: 'x' },
    ] } }),
    J({ type: 'attachment', attachment: { type: 'hook_additional_context', hookEvent: 'SessionStart', content: ['abcd', 'ef'] } }),
    J({ type: 'attachment', attachment: { type: 'hook_additional_context', hookEvent: 'PreToolUse', content: 'advice' } }),
  ];
  const { calls, overhead } = parseTranscript(lines, 's1');

  it('pairs tool_use with its tool_result and keeps cwd', () => {
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ session: 's1', tool: 'Bash', cwd: '/r', resultChars: 3, isError: false });
    expect(calls[1]).toMatchObject({ tool: 'Read', resultChars: 5, isError: true });
  });

  it('splits SessionStart context from per-tool advisories', () => {
    expect(overhead).toEqual({
      session: 's1', sessionStartCount: 1, sessionStartChars: 6, advisoryCount: 1, advisoryChars: 6,
      advisoryBySource: { other: { count: 1, chars: 6 } },
    });
  });

  it('attributes advisories to the hook that wrote them', () => {
    expect(advisorySource('[ADVISE] STALE TEST WARNING\n...')).toBe('rig:stale-test');
    expect(advisorySource('[BLOCK] ZERO-DEFECT VIOLATION')).toBe('rig:zero-defect');
    expect(advisorySource('[ADVISE] Tool Router: native_read detected')).toBe('rig:router');
    expect(advisorySource('jCodemunch hint: this is a 4,440-byte code file')).toBe('jcodemunch-hook');
    expect(advisorySource('something else')).toBe('other');
  });

  it('resultLength handles strings, block arrays and junk', () => {
    expect(resultLength('abc')).toBe(3);
    expect(resultLength([{ text: 'ab' }, { type: 'image' }, null])).toBe(2);
    expect(resultLength(undefined)).toBe(0);
  });
});

describe('splitCdPrefix', () => {
  it('resolves absolute, relative, quoted and chained cd prefixes', () => {
    expect(splitCdPrefix('cd /x && ls', '/r')).toEqual({ command: 'ls', cwd: '/x' });
    expect(splitCdPrefix('cd sub; cd .. && git status', '/r')).toEqual({ command: 'git status', cwd: '/r' });
    expect(splitCdPrefix('cd "/a b" && cat f', '/r')).toEqual({ command: 'cat f', cwd: '/a b' });
    expect(splitCdPrefix('cd ~/p && ls', '/r', '/home/u')).toEqual({ command: 'ls', cwd: '/home/u/p' });
  });
  it('returns a null cwd when the target cannot be resolved', () => {
    expect(splitCdPrefix('cd ~/p && ls', '/r').cwd).toBeNull();
    expect(splitCdPrefix('cd rel && ls', null)).toEqual({ command: 'ls', cwd: null });
  });
  it('leaves commands without a cd prefix alone', () => {
    expect(splitCdPrefix('  grep -rn foo src ', '/r')).toEqual({ command: 'grep -rn foo src', cwd: '/r' });
  });
});

describe('classifyCommand', () => {
  it.each([
    ['grep -rn foo src', 'grep'],
    ['rg foo', 'rg'],
    ['cat package.json', 'cat'],
    ['head -50 README.md 2>/dev/null', 'head'],
    ['find . -name "*.ts"', 'find'],
    ['git status', 'git-status'],
    ['git -C /x --no-pager log -5', 'git-log'],
    ['git branch -a', 'git-branch'],
  ])('allows %s', (cmd, family) => {
    const c = classifyCommand(cmd);
    expect(c.ok && c.family).toBe(family);
  });

  it('allows read-only pipelines and chains, keeping the first family', () => {
    const c = classifyCommand('grep -rn foo src 2>/dev/null | head -20');
    expect(c).toEqual({ ok: true, family: 'grep', command: 'grep -rn foo src | head -20', compound: true });
    const d = classifyCommand("git status && echo '---' && git log -3 | cat");
    expect(d.ok && d.family).toBe('git-status');
    expect(d.ok && d.compound).toBe(true);
    expect(classifyCommand("grep 'a|b;c' f")).toMatchObject({ ok: true, compound: false });
  });

  it('refuses a filter as the first segment', () => {
    expect(classifyCommand('sort x | head')).toEqual({ ok: false, reason: 'not-allowlisted' });
  });

  it('splitSegments is quote-aware', () => {
    expect(splitSegments("grep 'x|y' a || true")).toEqual({ segments: ["grep 'x|y' a", 'true'] });
  });

  it('strips harmless stderr redirections', () => {
    const c = classifyCommand('ls src 2>&1');
    expect(c.ok && c.command).toBe('ls src');
  });

  it.each([
    ['cat a > b', 'redirect'],
    ['grep $X f', 'expansion'],
    ['grep "$X" f', 'expansion'],
    ['ls && rm x', 'not-allowlisted'],
    ['ls | sh', 'not-allowlisted'],
    ['ls | xargs rm', 'not-allowlisted'],
    ['ls &', 'background'],
    ['ls $(pwd)', 'expansion'],
    ['cat "a', 'unbalanced-quote'],
    ['ls ||', 'empty-segment'],
    ['rm -rf x', 'not-allowlisted'],
    ['find . -name x -delete', 'find-action'],
    ['find . -exec rm {} ;', 'multiline-or-group'],
    ['find . -execdir echo {} +', 'multiline-or-group'],
    ['find . -name x -execdir pwd', 'find-action'],
    ['tail -f log', 'tail-follow'],
    ['tail -n5 -F log', 'tail-follow'],
    ['git push', 'git-subcommand'],
    ['git branch -D main', 'git-branch-mutation'],
    ['git diff --output=x', 'git-output-file'],
    ['tree -o out.txt', 'tree-output-file'],
    ['', 'empty'],
  ])('refuses %s', (cmd, reason) => {
    const c = classifyCommand(cmd);
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.reason).toBe(reason);
  });
});

describe('replayOne', () => {
  const outputs: Record<string, string> = { 'grep -rn foo src': 'x'.repeat(100), 'rtk grep -rn foo src': 'x'.repeat(30) };
  const run: Runner = async cmd => ({ output: outputs[cmd] ?? '', exitCode: 0, timedOut: false });
  const base = { family: 'grep' as const, compound: false, command: 'grep -rn foo src', cwd: '/r', occurrences: 2, recordedChars: 100 };

  it('runs the rewritten command when rtk offers one (exit 0 or 3)', async () => {
    for (const exit of [0, 3]) {
      const rw: Rewriter = async () => ({ exit, rewritten: 'rtk grep -rn foo src' });
      const r = await replayOne(base, run, rw);
      expect(r).toMatchObject({ rawChars: 100, rtkChars: 30, rtkCommand: 'rtk grep -rn foo src', rewriteExit: exit });
    }
  });

  it('counts no saving when rtk has no equivalent', async () => {
    let calls = 0;
    const counting: Runner = async c => { calls++; return run(c, '/r'); };
    const r = await replayOne(base, counting, async () => ({ exit: 1, rewritten: null }));
    expect(r).toMatchObject({ rawChars: 100, rtkChars: 100, rtkCommand: null });
    expect(calls).toBe(1);
  });

  it('measure ignores ANSI colour codes', () => {
    expect(measure(String.fromCharCode(27) + '[31mred' + String.fromCharCode(27) + '[0m')).toBe(3);
  });
});

describe('summarize', () => {
  const rec = (o: Partial<ReplayRecord>): ReplayRecord => ({
    family: 'grep', compound: false, command: 'c', cwd: '/r', occurrences: 1, recordedChars: 100, rewriteExit: 0,
    rtkCommand: 'rtk c', rawChars: 100, rtkChars: 40, rawExit: 0, rtkExit: 0, timedOut: false, ...o,
  });

  it('weights by occurrences, caps output and reports per family', () => {
    const s = summarize([
      rec({ occurrences: 3 }),
      rec({ family: 'cat', rawChars: 50_000, rtkChars: 10_000, recordedChars: 30_000 }),
      rec({ family: 'ls', rtkCommand: null, rewriteExit: 1, rtkChars: 100 }),
      rec({ timedOut: true }),
    ], { cap: 30_000 });
    const by = Object.fromEntries(s.families.map(f => [f.family, f]));
    expect(by.grep).toMatchObject({ unique: 1, occurrences: 3, rawChars: 300, rtkChars: 120, rewriteRate: 1 });
    expect(by.grep.savedPct).toBeCloseTo(60);
    expect(by.cat).toMatchObject({ rawChars: 30_000, rtkChars: 10_000 });
    expect(by.ls).toMatchObject({ rewriteRate: 0, savedPct: 0, medianRatio: null });
    expect(s.total.unique).toBe(3);
    expect(s.families[0].family).toBe('cat');
  });

  it('excludes replays whose raw command now fails, unless asked not to', () => {
    const failed = rec({ rawExit: 1 });
    const s = summarize([failed, rec({})]);
    expect(s.total.unique).toBe(1);
    expect(s.excluded).toEqual({ timedOut: 0, failed: 1, drifted: 0 });
    expect(summarize([failed], { excludeFailed: false }).total.unique).toBe(1);
  });

  it('flags exit-status mismatches between raw and rtk', () => {
    expect(summarize([rec({ rtkExit: 1 })]).total.exitMismatch).toBe(1);
  });

  it('rewriteCoverage splits what rig rewrites from what its compound guard forfeits', () => {
    const c = rewriteCoverage([
      { compound: false, exit: 0, occurrences: 10 },
      { compound: false, exit: 1, occurrences: 10 },
      { compound: true, exit: 3, occurrences: 60 },
      { compound: true, exit: 1, occurrences: 20 },
    ]);
    expect(c).toMatchObject({ totalCalls: 100, rigRewrites: 10, forfeited: 60, rigRewritePct: 10, forfeitedPct: 60 });
    expect(rewriteCoverage([]).forfeitedPct).toBe(0);
  });

  it('can exclude records whose replay drifted from the transcript', () => {
    const drift = rec({ recordedChars: 10, rawChars: 1000, rtkChars: 400 });
    expect(isDrifted(drift)).toBe(true);
    expect(isDrifted(rec({ recordedChars: 40 }))).toBe(false); // recorded matches the rtk size
    expect(isDrifted(rec({ recordedChars: 0, rawChars: 0, rtkChars: 0 }))).toBe(false);
    expect(summarize([drift, rec({})], { excludeDrifted: true }).total.unique).toBe(1);
  });

  it('formats a markdown table with a total row', () => {
    const t = formatTable(summarize([rec({})]));
    expect(t.split('\n')).toHaveLength(4);
    expect(t).toContain('| ALL |');
  });
});
