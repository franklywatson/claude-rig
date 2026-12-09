/**
 * Tool-layer replay benchmark: CLI entry.
 *
 *   npx tsx bench/tool-layer/run.ts [--root DIR] [--limit N] [--out DIR] [--concurrency N]
 *
 * Walks Claude Code transcripts, replays allowlisted read-only Bash commands raw
 * and through `rtk rewrite`, and writes per-command records plus an aggregate
 * report to --out (default bench/tool-layer/results, gitignored: the records
 * hold commands and paths from private repos). rtk runs under a throwaway HOME
 * so the replay neither pollutes nor reads the user's own rtk tracking DB.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { parseTranscript, splitCdPrefix, type SessionOverhead } from './corpus.js';
import { classifyCommand, replayOne, type Family, type ReplayRecord, type RunResult } from './rtk-replay.js';
import { formatTable, rewriteCoverage, summarize, type CoverageRow } from './report.js';
import { isCompoundCommand } from '../../src/router/intent.js';

const args = process.argv.slice(2);
const opt = (name: string, dflt: string) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const ROOT = opt('root', join(homedir(), '.claude', 'projects'));
const OUT = opt('out', join(import.meta.dirname, 'results'));
const LIMIT = Number(opt('limit', '0')) || Infinity;
const CONCURRENCY = Number(opt('concurrency', '4'));
const TIMEOUT_MS = 10_000;
const MAX_CAPTURE = 1_000_000;
/** most frequent unique Bash commands probed with `rtk rewrite` for coverage */
const COVERAGE_LIMIT = Number(opt('coverage-limit', '0')) || Infinity;
/** reuse an earlier records.jsonl instead of replaying (coverage + overhead only) */
const REUSE = args.includes('--reuse-records');

function walk(dir: string, acc: string[] = []): string[] {
  let ents;
  try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of ents) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (e.name.endsWith('.jsonl')) acc.push(p);
  }
  return acc;
}

const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };

const benchHome = mkdtempSync(join(tmpdir(), 'rig-bench-home-'));
const env = { ...process.env, HOME: benchHome, GIT_PAGER: 'cat', PAGER: 'cat', NO_COLOR: '1', LC_ALL: 'C' };

function sh(command: string, cwd: string): Promise<RunResult> {
  return new Promise(resolve => {
    const child = spawn('sh', ['-c', command], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const take = (b: Buffer) => { if (out.length < MAX_CAPTURE) out += b.toString('utf8'); };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    let timedOut = false;
    const t = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, TIMEOUT_MS);
    child.on('close', code => {
      clearTimeout(t);
      // a pipeline masks a missing binary (`rg x | head` exits 0): treat it as failed
      const missing = /^sh: [^\n]*: command not found$/m.test(out);
      resolve({ output: out.slice(0, MAX_CAPTURE), exitCode: missing ? 127 : code, timedOut });
    });
    child.on('error', () => { clearTimeout(t); resolve({ output: '', exitCode: null, timedOut }); });
  });
}

function rewrite(command: string, cwd: string) {
  return new Promise<{ exit: number | null; rewritten: string | null }>(resolve => {
    const child = spawn('rtk', ['rewrite', command], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (b: Buffer) => { out += b.toString('utf8'); });
    child.on('close', code => resolve({ exit: code, rewritten: out.trim() || null }));
    child.on('error', () => resolve({ exit: null, rewritten: null }));
  });
}

async function main() {
  const files = walk(ROOT);
  const toolCounts: Record<string, number> = {};
  const toolChars: Record<string, number> = {};
  const refused: Record<string, number> = {};
  const overheads: SessionOverhead[] = [];
  const unique = new Map<string, { family: Family; compound: boolean; command: string; cwd: string; occurrences: number; recordedChars: number }>();
  const allBash = new Map<string, { command: string; cwd: string; occurrences: number }>();
  let bashCalls = 0, replayable = 0, missingCwd = 0;

  for (const f of files) {
    let text: string;
    try { text = readFileSync(f, 'utf8'); } catch { continue; }
    const { calls, overhead } = parseTranscript(text.split('\n'), relative(ROOT, f));
    overheads.push(overhead);
    for (const c of calls) {
      toolCounts[c.tool] = (toolCounts[c.tool] ?? 0) + 1;
      toolChars[c.tool] = (toolChars[c.tool] ?? 0) + c.resultChars;
      if (c.tool !== 'Bash' || typeof c.input.command !== 'string') continue;
      bashCalls++;
      const s = splitCdPrefix(c.input.command, c.cwd, homedir());
      const ak = s.command;
      const ab = allBash.get(ak);
      if (ab) ab.occurrences++;
      else allBash.set(ak, { command: s.command, cwd: s.cwd && isDir(s.cwd) ? s.cwd : homedir(), occurrences: 1 });
      const k = classifyCommand(s.command);
      if (!k.ok) { refused[k.reason] = (refused[k.reason] ?? 0) + 1; continue; }
      if (!s.cwd || !isDir(s.cwd)) { missingCwd++; continue; }
      replayable++;
      const key = s.cwd + '\0' + k.command;
      const u = unique.get(key);
      if (u) u.occurrences++;
      else unique.set(key, { family: k.family, compound: k.compound, command: k.command, cwd: s.cwd, occurrences: 1, recordedChars: c.resultChars });
    }
  }

  const queue = [...unique.values()].sort((a, b) => b.occurrences - a.occurrences).slice(0, LIMIT);
  console.error(`[bench] ${files.length} transcripts, ${bashCalls} Bash calls, ${replayable} replayable, ${unique.size} unique; replaying ${queue.length}`);
  let records: ReplayRecord[] = [];
  let next = 0;
  if (REUSE) {
    records = readFileSync(join(OUT, 'records.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    // records from before the missing-binary check: drop families whose binary sh cannot find
    for (const bin of ['rg', 'tree']) {
      const probe = await sh('command -v ' + bin, benchHome);
      if (probe.exitCode !== 0 || !probe.output.trim()) records = records.filter(r => r.family !== bin);
    }
    next = queue.length;
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < queue.length) {
      const item = queue[next++];
      records.push(await replayOne(item, sh, rewrite));
      if (records.length % 100 === 0) console.error(`[bench] ${records.length}/${queue.length}`);
    }
  }));

  // Coverage: which Bash calls would rtk rewrite at all? (rewrite only, nothing executed)
  const probe = [...allBash.values()].sort((a, b) => b.occurrences - a.occurrences).slice(0, COVERAGE_LIMIT);
  const coverageRows: CoverageRow[] = [];
  let pi = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (pi < probe.length) {
      const p = probe[pi++];
      const rw = await rewrite(p.command, p.cwd);
      coverageRows.push({ compound: isCompoundCommand(p.command), exit: rw.exit, occurrences: p.occurrences });
    }
  }));
  const coverage = { probedUnique: probe.length, uniqueBash: allBash.size, ...rewriteCoverage(coverageRows) };

  const rtkGain = await sh('rtk gain -f json', benchHome);
  const all = summarize(records);
  const faithful = summarize(records, { excludeDrifted: true });
  const simple = summarize(records.filter(r => !r.compound));
  const compound = summarize(records.filter(r => r.compound));
  const withStart = overheads.filter(o => o.sessionStartCount > 0);
  const overhead = {
    sessions: overheads.length,
    sessionsWithStartContext: withStart.length,
    sessionStartChars: withStart.reduce((n, o) => n + o.sessionStartChars, 0),
    meanSessionStartChars: withStart.length ? Math.round(withStart.reduce((n, o) => n + o.sessionStartChars, 0) / withStart.length) : 0,
    advisoryCount: overheads.reduce((n, o) => n + o.advisoryCount, 0),
    advisoryChars: overheads.reduce((n, o) => n + o.advisoryChars, 0),
    advisoryBySource: overheads.reduce<Record<string, { count: number; chars: number }>>((acc, o) => {
      for (const [k, v] of Object.entries(o.advisoryBySource)) {
        const a = acc[k] ?? (acc[k] = { count: 0, chars: 0 });
        a.count += v.count;
        a.chars += v.chars;
      }
      return acc;
    }, {}),
  };
  const corpus = { transcripts: files.length, bashCalls, replayable, missingCwd, uniqueReplayable: unique.size, replayed: records.length, timedOut: records.filter(r => r.timedOut).length, refused, toolCounts, toolChars };

  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'records.jsonl'), records.map(r => JSON.stringify(r)).join('\n') + '\n');
  let gain: unknown = null;
  try { gain = JSON.parse(rtkGain.output); } catch { /* rtk gain format drift: leave null */ }
  writeFileSync(join(OUT, 'summary.json'), JSON.stringify({ generatedAt: new Date().toISOString(), corpus, coverage, overhead, all, faithful, simple, compound, rtkGain: gain }, null, 2));
  const md = [
    '# Tool-layer replay: rtk', '',
    `Corpus: ${files.length} transcripts, ${bashCalls} Bash calls, ${replayable} replayable (${unique.size} unique), ${records.length} replayed.`, '',
    '## Rewrite coverage (all Bash calls, occurrence-weighted)', '',
    `- probed ${coverage.probedUnique} of ${coverage.uniqueBash} unique commands (${coverage.totalCalls} calls)`,
    `- simple commands: ${coverage.simple.rewritable}/${coverage.simple.total} rewritable — rig rewrites these (${coverage.rigRewritePct.toFixed(1)}% of all calls)`,
    `- compound commands: ${coverage.compound.rewritable}/${coverage.compound.total} rewritable — rig skips these (${coverage.forfeitedPct.toFixed(1)}% of all calls forfeited)`, '',
    `## All replayed commands (excluded: ${all.excluded.failed} now failing, ${all.excluded.timedOut} timed out)`, '', formatTable(all), '',
    '## Simple commands (rig rewrites today)', '', formatTable(simple), '',
    '## Compound commands (rig skips the rewrite)', '', formatTable(compound), '',
    '## Faithful subset (replay within 50% of the recorded result)', '', formatTable(faithful), '',
    '## Fixed overhead per session (hook-injected context)', '',
    `- sessions: ${overhead.sessions}; with SessionStart context: ${overhead.sessionsWithStartContext}`,
    `- mean SessionStart context: ${overhead.meanSessionStartChars} chars (~${Math.round(overhead.meanSessionStartChars / 4)} tok)`,
    `- per-tool advisories: ${overhead.advisoryCount} injections, ${overhead.advisoryChars} chars (~${Math.round(overhead.advisoryChars / 4)} tok)`,
    ...Object.entries(overhead.advisoryBySource).sort((a, b) => b[1].chars - a[1].chars)
      .map(([k, v]) => `  - ${k}: ${v.count} injections, ~${Math.round(v.chars / 4)} tok`),
    '',
  ].join('\n');
  writeFileSync(join(OUT, 'summary.md'), md);
  console.log(md);
}

main().catch(e => { console.error(e); process.exit(1); });
