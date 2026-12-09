import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initCommand } from '../../src/cli/init.js';
import { runHook } from '../helpers/hook-runner.js';
import { sessionCachePath } from '../../src/session/cache.js';

// Hooks generated against a rig dist that does not exist: the load fails.
describe('hooks when rig cannot be loaded', () => {
  const TIMEOUT = 30_000;
  let tempDir: string;
  let missingDist: string;
  const scripts = (name: string) => join(tempDir, '.claude', 'hooks', 'scripts', name);

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'rig-e2e-loadfail-'));
    missingDist = join(tempDir, 'moved-rig', 'dist');
    await initCommand(tempDir, { force: false, rigDistDir: missingDist });
  }, TIMEOUT);

  afterAll(() => {
    const cachePath = sessionCachePath(tempDir);
    if (existsSync(cachePath)) unlinkSync(cachePath);
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('session-start warns on stderr and to the agent, exit 0', async () => {
    const r = await runHook(scripts('session-start.ts'), {}, tempDir);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain(missingDist);
    expect(r.stderr).toContain('rig init');
    expect(r.stderr).toMatch(/routing and enforcement are OFF/i);
    const out = JSON.parse(r.stdout);
    expect(out.hookSpecificOutput.hookEventName).toBe('SessionStart');
    expect(out.hookSpecificOutput.additionalContext).toContain(missingDist);
    expect(out.hookSpecificOutput.additionalContext).toContain('rig init');
  }, TIMEOUT);

  for (const name of ['pre-tool-use.ts', 'post-tool-use.ts']) {
    const input = { tool_name: 'Read', tool_input: { file_path: '/x.ts' } };

    it(`${name} stays silent by default, exit 0`, async () => {
      const r = await runHook(scripts(name), input, tempDir);
      expect(r.exitCode).toBe(0);
      expect(r.stderr).toBe('');
      expect(r.stdout).toBe('');
    }, TIMEOUT);

    it(`${name} logs the load error to stderr under RIG_DEBUG, exit 0`, async () => {
      const r = await runHook(scripts(name), input, tempDir, { RIG_DEBUG: '1' });
      expect(r.exitCode).toBe(0);
      expect(r.stderr).toContain('[rig]');
      expect(r.stderr).toContain(missingDist);
      expect(r.stdout).toBe('');
    }, TIMEOUT);
  }
});
