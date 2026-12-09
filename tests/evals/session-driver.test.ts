import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { TeardownRegistry } from '../../evals/runner.js';
import { SCENARIOS } from '../../evals/scenarios.js';
import { buildClaudeArgs, sessionFragmentOwnedBy, materializeProjectFiles, buildSessionEnv, makeLiveDriver } from '../../evals/session-driver.js';

describe('drive: claude args', () => {
  it('builds headless stream-json args with model and permission bypass', () => {
    const a = buildClaudeArgs('do X', 'claude-opus-4-8');
    expect(a).toContain('-p');
    expect(a).toContain('do X');
    expect(a.join(' ')).toContain('--model claude-opus-4-8');
    expect(a.join(' ')).toContain('--output-format stream-json');
    expect(a).toContain('--dangerously-skip-permissions');
  });
});

describe('drive: session-fragment ownership (data-loss guard)', () => {
  const TEMP = '/private/var/folders/x/rig-eval-AbCdEf';
  it('owns a fragment whose cwd equals the temp dir', () => {
    expect(sessionFragmentOwnedBy(JSON.stringify({ cwd: TEMP }), [TEMP])).toBe(true);
  });
  it('does NOT own a foreign fragment that merely MENTIONS the temp dir', () => {
    // The exact data-loss path the reviewer proved: a main-repo cache whose
    // editedFiles/state mentions the temp path must not be tracked for deletion.
    const foreign = JSON.stringify({
      cwd: '/Users/jerome/tools/skills/claude-rig',
      editedFiles: { source: [`${TEMP}/src/x.ts`] },
    });
    expect(sessionFragmentOwnedBy(foreign, [TEMP])).toBe(false);
  });
  it('matches either the raw or the canonicalized temp dir', () => {
    expect(sessionFragmentOwnedBy(JSON.stringify({ cwd: '/var/folders/x/rig-eval-AbCdEf' }),
      ['/var/folders/x/rig-eval-AbCdEf', TEMP])).toBe(true);
  });
  it('fail-safe on malformed JSON (does not track)', () => {
    expect(sessionFragmentOwnedBy('{not json', [TEMP])).toBe(false);
  });
});

describe('drive: materializeProjectFiles', () => {
  it('copies fixture files into the temp project, creating parent dirs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rig-eval-files-'));
    try {
      materializeProjectFiles(dir, [
        { dest: 'src/router.ts', src: 'evals/fixtures/divert-project/src/router.ts' },
        { dest: 'BRIEF.md', src: 'evals/fixtures/divert-positive.md' },
      ]);
      expect(existsSync(join(dir, 'src/router.ts'))).toBe(true);
      expect(existsSync(join(dir, 'BRIEF.md'))).toBe(true);
      // Content is copied verbatim (the divert target symbol is present).
      expect(readFileSync(join(dir, 'src/router.ts'), 'utf-8')).toContain('routeRequest');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is a no-op for a scenario with no project files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rig-eval-empty-'));
    try {
      materializeProjectFiles(dir, []);
      expect(existsSync(join(dir, 'src/router.ts'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('drive: per-scenario env', () => {
  it('buildSessionEnv layers scenario env over the base and pins the project dir', () => {
    const env = buildSessionEnv({ A: '1', CLAUDE_PROJECT_DIR: '/orchestrator' }, '/tmp/x', { env: { B: '2' } });
    expect(env).toMatchObject({ A: '1', B: '2', CLAUDE_PROJECT_DIR: '/tmp/x' });
    expect(buildSessionEnv({ A: '1' }, '/tmp/x', {})).toEqual({ A: '1', CLAUDE_PROJECT_DIR: '/tmp/x' });
  });
  it('drops an inherited agent-teams flag unless the scenario sets it', () => {
    const base = { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1', A: '1' };
    const off = buildSessionEnv(base, '/tmp/x', {});
    expect('CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS' in off).toBe(false);
    expect(off.A).toBe('1');
    const on = buildSessionEnv({}, '/tmp/x', { env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' } });
    expect(on.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS).toBe('1');
  });
  it('a scenario env reaches the spawned claude -p (and rig init)', async () => {
    const reg = new TeardownRegistry();
    const calls: Array<{ cmd: string; env?: NodeJS.ProcessEnv }> = [];
    const exec = ((cmd: string, _args: string[], opts: { env?: NodeJS.ProcessEnv }) => {
      calls.push({ cmd, env: opts.env });
      return '{"type":"result","result":"ok"}';
    }) as never;
    const team = SCENARIOS.find((s) => s.id === 'sdd-team-offer')!;
    try {
      await makeLiveDriver(reg, 1000, exec)(team, 'm');
      const claude = calls.find((c) => c.cmd === 'claude')!;
      expect(claude.env?.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS).toBe('1');
      expect(claude.env?.CLAUDE_PROJECT_DIR).toBeTruthy();
    } finally {
      reg.cleanup();
    }
  });
});
