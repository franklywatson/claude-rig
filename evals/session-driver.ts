// Live claude -p driver: scaffold a temp project → rig init → run loop-design
// headlessly → capture stream-json → track artifacts for teardown. Not imported
// by unit tests (only buildClaudeArgs is pure-tested); exercised via `npm run eval`.

import { mkdtempSync, writeFileSync, readFileSync, readdirSync, realpathSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { execFileSync } from 'child_process';
import type { Scenario, ProjectFile } from './types.js';
import type { DriveSessionFn, Judge } from './runner.js';
import { TeardownRegistry } from './runner.js';
import { judgeNegative } from './grade.js';

export function buildClaudeArgs(prompt: string, model: string): string[] {
  return [
    '-p',
    prompt,
    '--model',
    model,
    '--output-format',
    'stream-json',
    '--verbose',
    '--dangerously-skip-permissions',
  ];
}

/** Environment for a scenario's nested session: the parent env, the temp project
 *  dir, and the scenario's own variables (e.g. the agent-teams flag) on top. */
export function buildSessionEnv(
  base: NodeJS.ProcessEnv,
  dir: string,
  scenario: Pick<Scenario, 'env'>,
): NodeJS.ProcessEnv {
  const env = { ...base, ...(scenario.env ?? {}), CLAUDE_PROJECT_DIR: dir };
  // An operator shell with the agent-teams flag set must not leak into scenarios
  // that do not ask for it (sdd-typed-dispatch would turn flaky).
  if (!scenario.env || !('CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS' in scenario.env)) {
    delete env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS;
  }
  return env;
}

/**
 * Ownership predicate for a session-cache fragment. Returns true only when the
 * fragment's `cwd` field EQUALS one of `ownedDirs` — never a substring match
 * over the whole file. A foreign cache (e.g. the orchestrator's own) can
 * *mention* the temp dir in its recorded state (edited-file lists, env paths);
 * matching raw content would track it for deletion — a data-loss path. Keying
 * on the `cwd` field is ownership, not mention.
 */
export function sessionFragmentOwnedBy(jsonContent: string, ownedDirs: string[]): boolean {
  let parsed: { cwd?: unknown };
  try {
    parsed = JSON.parse(jsonContent) as { cwd?: unknown };
  } catch {
    return false;
  }
  return typeof parsed.cwd === 'string' && ownedDirs.includes(parsed.cwd);
}

/** Copy a scenario's fixture files into the scaffolded project (creating parent
 *  dirs) so a routing/divert scenario has a real codebase to operate on. Runs
 *  after `rig init` and before `claude -p`, so session-start auto-indexes them. */
export function materializeProjectFiles(dir: string, files: ProjectFile[]): void {
  for (const f of files) {
    const dest = join(dir, f.dest);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, readFileSync(join(process.cwd(), f.src), 'utf-8'));
  }
}

/** Track /tmp/rig-session-*.json fragments OWNED BY `dir` (cwd-equality, not a
 *  content substring) so teardown can never delete a foreign session cache. */
function trackSessionFragments(dir: string, reg: TeardownRegistry): void {
  const owned = [dir];
  // macOS: /var/folders/... canonicalizes to /private/var/folders/...; the
  // session cache stores the realpath'd cwd, so match both forms.
  try {
    const real = realpathSync(dir);
    if (real !== dir) owned.push(real);
  } catch {
    // dir may already be gone; the raw form still suffices
  }
  let entries: string[];
  try {
    entries = readdirSync('/tmp').filter((f) => f.startsWith('rig-session-') && f.endsWith('.json'));
  } catch {
    return;
  }
  for (const f of entries) {
    const p = join('/tmp', f);
    try {
      if (sessionFragmentOwnedBy(readFileSync(p, 'utf-8'), owned)) reg.track(p);
    } catch {
      // ignore unreadable/race-deleted fragments
    }
  }
}

/** Default per-session wall: 10 minutes. A single-turn Opus design session
 *  under superpowers 7.0.x (which digs into project context before producing
 *  output) was observed exceeding the old 300s cap (live run, 2026-11-21) —
 *  a cap that tight biases results toward timeouts on legitimately long
 *  design turns. Driver errors are contained per-run by runScenario, so a
 *  timeout now degrades to one failed run, never a crash of the whole eval. */
export function makeLiveDriver(
  reg: TeardownRegistry,
  timeoutMs = 600000,
  exec: typeof execFileSync = execFileSync,
): DriveSessionFn {
  return async (scenario: Scenario, model: string): Promise<string> => {
    const dir = mkdtempSync(join(tmpdir(), 'rig-eval-'));
    reg.track(dir);
    // Pin the nested session's CLAUDE_PROJECT_DIR to the temp dir so its rig
    // hooks key their session cache to the temp project — not to this
    // orchestrator's repo (inherited from the parent env). This keeps the
    // nested fragment self-contained and reclaimable by cwd-ownership teardown.
    const env = buildSessionEnv(process.env, dir, scenario);
    // Bound rig init too — an unbounded hang here stalls the eval forever
    // (the same failure class the claude timeout guards against).
    exec('rig', ['init'], { cwd: dir, stdio: 'ignore', env, timeout: 120000 });
    writeFileSync(join(dir, 'BRIEF.md'), readFileSync(join(process.cwd(), scenario.briefFile), 'utf-8'));
    if (scenario.projectFiles) materializeProjectFiles(dir, scenario.projectFiles);
    let out: string;
    try {
      out = exec('claude', buildClaudeArgs(scenario.prompt, model), {
        cwd: dir,
        env,
        encoding: 'utf-8',
        timeout: timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
      });
    } finally {
      // Track fragments on failure too: a killed or errored claude session
      // still wrote a session-cache fragment keyed to the temp cwd, and a
      // throw here would skip tracking and leak it past teardown.
      trackSessionFragments(dir, reg);
    }
    return out;
  };
}

/** Live judge: a plain headless claude call (no skill) returning a verdict. */
export function makeJudge(model: string, timeoutMs = 120000): Judge {
  const drive = async (prompt: string): Promise<string> => {
    return execFileSync('claude', ['-p', prompt, '--model', model, '--dangerously-skip-permissions'], {
      encoding: 'utf-8',
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
    });
  };
  return (transcript: string) => judgeNegative(transcript, drive);
}
