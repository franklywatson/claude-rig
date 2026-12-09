/**
 * jcodemunch / graphify comparison: CLI entry.
 *
 *   npx tsx bench/tool-layer/run-jm.ts [--root DIR] [--out DIR] [--limit N]
 *
 * Uses only repos jcodemunch has ALREADY indexed (nothing new is indexed;
 * jcodemunch may refresh stale entries of those indexes, as in normal use).
 *  (a) native Read of a whole code file  vs  get_file_outline (+ one median symbol)
 *  (b) identifier grep over the repo     vs  search_symbols / check_references / graphify explain
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname, isAbsolute, join, relative } from 'node:path';
import { parseTranscript, splitCdPrefix } from './corpus.js';
import { McpClient } from './mcp-client.js';
import { findRepo, isIdentifierPattern, medianSymbolChars, outlineSpans, parseMunch, readToolChars, readsBeforeEdit, resultCount } from './jcodemunch.js';
import { measure } from './rtk-replay.js';
import { DEFAULT_OUTPUT_CAP, CHARS_PER_TOKEN } from './report.js';
import { scoreJcodemunchValue } from '../../src/router/jcodemunch-value.js';

const args = process.argv.slice(2);
const opt = (n: string, d: string) => { const i = args.indexOf('--' + n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const ROOT = opt('root', join(homedir(), '.claude', 'projects'));
const OUT = opt('out', join(import.meta.dirname, 'results'));
const LIMIT = Number(opt('limit', '500'));
const CODE = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java', '.kt', '.rb', '.php', '.cs', '.c', '.h', '.cpp', '.hpp', '.swift', '.scala', '.vue', '.svelte']);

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
const isFile = (p: string) => { try { return statSync(p).isFile(); } catch { return false; } };

function run(cmd: string, argv: string[], cwd: string, timeoutMs = 15_000): Promise<{ out: string; code: number | null }> {
  return new Promise(resolve => {
    const c = spawn(cmd, argv, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const take = (b: Buffer) => { if (out.length < 1_000_000) out += b.toString('utf8'); };
    c.stdout.on('data', take); c.stderr.on('data', take);
    const t = setTimeout(() => c.kill('SIGKILL'), timeoutMs);
    c.on('close', code => { clearTimeout(t); resolve({ out, code }); });
    c.on('error', () => { clearTimeout(t); resolve({ out: '', code: null }); });
  });
}

interface Repo { repo: string; root: string }
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1]; };
const tok = (c: number) => Math.round(c / CHARS_PER_TOKEN).toLocaleString('en-US');
const cap = (n: number) => Math.min(n, DEFAULT_OUTPUT_CAP);

async function main() {
  const jm = await McpClient.start('uvx', ['jcodemunch-mcp'], { ...process.env, JCODEMUNCH_REPO_VISIBILITY: 'all' });
  const listing = (await jm.callTool('list_repos', {})).text;
  let repos: Repo[] = [];
  const t = parseMunch(listing).find(x => x.name === 'repos');
  if (t) repos = t.rows.filter(r => r.status === 'loadable').map(r => ({ repo: r.repo, root: r.source_root }));
  else { try { repos = JSON.parse(listing).repos.filter((r: any) => r.status === 'loadable').map((r: any) => ({ repo: r.repo, root: r.source_root })); } catch { /* none */ } }

  const reads = new Map<string, { path: string; repo: Repo; occurrences: number; beforeEdit: number }>();
  const idents = new Map<string, { id: string; repo: Repo; occurrences: number; source: string }>();
  let readCalls = 0, wholeCodeReads = 0, identSearches = 0;
  for (const f of walk(ROOT)) {
    let text: string;
    try { text = readFileSync(f, 'utf8'); } catch { continue; }
    const calls = parseTranscript(text.split('\n')).calls;
    const preEdit = readsBeforeEdit(calls);
    for (const [ci, c] of calls.entries()) {
      if (c.tool === 'Read' && typeof c.input.file_path === 'string') {
        readCalls++;
        const p = c.input.file_path;
        if (c.input.offset !== undefined || c.input.limit !== undefined || !CODE.has(extname(p))) continue;
        wholeCodeReads++;
        const repo = findRepo(p, repos);
        if (!repo || !isFile(p)) continue;
        const r = reads.get(p);
        const be = preEdit.has(ci) ? 1 : 0;
        if (r) { r.occurrences++; r.beforeEdit += be; } else reads.set(p, { path: p, repo, occurrences: 1, beforeEdit: be });
      } else if (c.tool === 'Grep' && typeof c.input.pattern === 'string' && isIdentifierPattern(c.input.pattern)) {
        identSearches++;
        const where = typeof c.input.path === 'string' && isAbsolute(c.input.path) ? c.input.path : c.cwd ?? '';
        const repo = findRepo(where.endsWith('/') ? where : where + '/', repos);
        if (!repo) continue;
        const k = repo.repo + '\0' + c.input.pattern;
        const e = idents.get(k);
        if (e) e.occurrences++; else idents.set(k, { id: c.input.pattern, repo, occurrences: 1, source: 'Grep' });
      } else if (c.tool === 'Bash' && typeof c.input.command === 'string') {
        const s = splitCdPrefix(c.input.command, c.cwd, homedir());
        if (!s.cwd || !/^(grep|rg)\s/.test(s.command)) continue;
        const cwd = s.cwd;
        const d = scoreJcodemunchValue(s.command, {
          existsCheck: p => existsSync(isAbsolute(p) ? p : join(cwd, p)),
          statCheck: p => { try { const st = statSync(isAbsolute(p) ? p : join(cwd, p)); return { size: st.size, isFile: st.isFile() }; } catch { return { size: 0, isFile: false }; } },
          outlineBytes: 8192,
        });
        if (!d || d.shape === 'outline' || !d.target) continue;
        identSearches++;
        const repo = findRepo(cwd + '/', repos);
        if (!repo) continue;
        const k = repo.repo + '\0' + d.target;
        const e = idents.get(k);
        if (e) e.occurrences++; else idents.set(k, { id: d.target, repo, occurrences: 1, source: 'Bash' });
      }
    }
  }

  const readQ = [...reads.values()].sort((a, b) => b.occurrences - a.occurrences).slice(0, LIMIT);
  const identQ = [...idents.values()].sort((a, b) => b.occurrences - a.occurrences).slice(0, LIMIT);
  console.error(`[jm] ${repos.length} indexed repos; reads ${reads.size} unique (${readQ.length} run), identifiers ${idents.size} unique (${identQ.length} run)`);

  const readRecs: any[] = [];
  let notIndexed = 0;
  for (const r of readQ) {
    let content: string;
    try { content = readFileSync(r.path, 'utf8'); } catch { continue; }
    let o;
    try { o = await jm.callTool('get_file_outline', { repo: r.repo.repo, file_path: relative(r.repo.root, r.path) }, 60_000); } catch { continue; }
    if (o.isError || resultCount(o.text) === 0) { notIndexed++; continue; }
    readRecs.push({
      occurrences: r.occurrences, beforeEdit: r.beforeEdit, ext: extname(r.path),
      readChars: readToolChars(content), outlineChars: o.text.length,
      symbolChars: medianSymbolChars(content, outlineSpans(o.text)),
    });
  }

  const identRecs: any[] = [];
  for (const e of identQ) {
    const g = await run('grep', ['-rnI', '--exclude-dir=node_modules', '--exclude-dir=.git', '--exclude-dir=dist', '--exclude-dir=graphify-out', '--', e.id, '.'], e.repo.root);
    const ss = await jm.callTool('search_symbols', { repo: e.repo.repo, query: e.id }, 60_000).catch(() => null);
    const cr = await jm.callTool('check_references', { repo: e.repo.repo, identifier: e.id }, 60_000).catch(() => null);
    const graph = join(e.repo.root, 'graphify-out', 'graph.json');
    const gx = existsSync(graph) ? await run('graphify', ['explain', e.id, '--graph', graph], e.repo.root) : null;
    identRecs.push({
      occurrences: e.occurrences, source: e.source,
      grepChars: measure(g.out), grepHit: g.code === 0,
      // an empty lookup is not a saving: the agent would fall back to grep
      searchSymbolsChars: ss && !ss.isError && resultCount(ss.text) > 0 ? ss.text.length : null,
      checkRefsChars: cr && !cr.isError && resultCount(cr.text) > 0 ? cr.text.length : null,
      graphifyChars: gx && gx.code === 0 ? measure(gx.out) : null,
    });
  }
  jm.close();

  // ---- aggregate (occurrence-weighted; grep capped like Bash output) ----
  const w = (rs: any[], f: (r: any) => number) => rs.reduce((n, r) => n + f(r) * r.occurrences, 0);
  // exploration reads only: a Read that precedes an Edit of the file cannot be replaced
  const explore = readRecs.map(r => ({ ...r, occurrences: r.occurrences - r.beforeEdit })).filter(r => r.occurrences > 0);
  const readAgg = {
    files: readRecs.length, notIndexed, occurrences: readRecs.reduce((n, r) => n + r.occurrences, 0),
    beforeEdit: readRecs.reduce((n, r) => n + r.beforeEdit, 0),
    exploreOccurrences: explore.reduce((n, r) => n + r.occurrences, 0),
    read: w(explore, r => r.readChars), outline: w(explore, r => r.outlineChars),
    outlinePlusSymbol: w(explore, r => r.outlineChars + r.symbolChars),
    medianOutlineRatio: median(readRecs.map(r => r.outlineChars / r.readChars)),
    outlineBiggerThanRead: readRecs.filter(r => r.outlineChars >= r.readChars).length,
  };
  const hits = identRecs.filter(r => r.grepHit);
  const both = (k: string) => hits.filter(r => r[k] !== null);
  const pair = (k: string) => { const rs = both(k); return { n: rs.length, grep: w(rs, r => cap(r.grepChars)), alt: w(rs, r => r[k]), median: median(rs.map(r => r[k] / Math.max(1, cap(r.grepChars)))) }; };
  const identAgg = { searched: identRecs.length, grepHits: hits.length, searchSymbols: pair('searchSymbolsChars'), checkReferences: pair('checkRefsChars'), graphify: pair('graphifyChars') };

  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'jm-records.json'), JSON.stringify({ readRecs, identRecs }, null, 1));
  writeFileSync(join(OUT, 'jm-summary.json'), JSON.stringify({ generatedAt: new Date().toISOString(), repos: repos.length, readCalls, wholeCodeReads, identSearches, readAgg, identAgg }, null, 2));
  const pct = (a: number, b: number) => b ? ((1 - a / b) * 100).toFixed(1) + '%' : '-';
  const row = (name: string, p: ReturnType<typeof pair>) => `| ${name} | ${p.n} | ${tok(p.grep)} | ${tok(p.alt)} | ${pct(p.alt, p.grep)} | ${p.median === null ? '-' : p.median.toFixed(2)} |`;
  const md = [
    '# Tool-layer comparison: jcodemunch / graphify', '',
    `${repos.length} indexed repos. Corpus: ${readCalls} Read calls, ${wholeCodeReads} whole-file code reads, ${identSearches} identifier searches.`, '',
    '## (a) Whole-file Read vs outline', '',
    `${readAgg.files} files with a non-empty outline (${readAgg.notIndexed} more were not in their repo's index). ${readAgg.occurrences} reads, of which ${readAgg.beforeEdit} preceded an Edit of the same file (Claude Code requires that Read) — the table covers the ${readAgg.exploreOccurrences} exploration reads.`, '',
    '| workflow | tok | saved vs Read |', '| --- | --- | --- |',
    `| native Read | ${tok(readAgg.read)} | - |`,
    `| get_file_outline only | ${tok(readAgg.outline)} | ${pct(readAgg.outline, readAgg.read)} |`,
    `| outline + one median symbol | ${tok(readAgg.outlinePlusSymbol)} | ${pct(readAgg.outlinePlusSymbol, readAgg.read)} |`, '',
    `Median outline/Read ratio ${readAgg.medianOutlineRatio?.toFixed(2)}; outline not smaller than the file for ${readAgg.outlineBiggerThanRead} files.`, '',
    '## (b) Identifier grep vs index lookups', '',
    `${identAgg.searched} identifiers searched; grep found matches for ${identAgg.grepHits}. Lookups that returned no results are excluded (the agent would fall back to grep).`, '',
    '| lookup | n | grep tok | lookup tok | saved | median lookup/grep |', '| --- | --- | --- | --- | --- | --- |',
    row('search_symbols (definition)', identAgg.searchSymbols),
    row('check_references (usages)', identAgg.checkReferences),
    row('graphify explain (neighbors)', identAgg.graphify), '',
  ].join('\n');
  writeFileSync(join(OUT, 'jm-summary.md'), md);
  console.log(md);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
