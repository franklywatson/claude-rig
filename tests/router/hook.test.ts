import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handlePreToolUse } from '../../src/router/hook.js';
import { SessionCache, sessionCachePath } from '../../src/session/cache.js';
import type { Environment, HarnessConfig, PythonEnv } from '../../src/types.js';
import { DEFAULT_CONFIG } from '../../src/config.js';
import { mkdtempSync, rmSync, unlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Narrow a router result to its advisory message ('' for null/rewrites). */
function msg(result: unknown): string {
  return (result as { message?: string } | null)?.message ?? '';
}

function makeEnv(overrides: Partial<Environment> = {}): Environment {
  return {
    rtkAvailable: false,
    rtkPath: null,
    jcodemunchAvailable: false,
    jcodemunchCwdIndexed: false,
    jcodemunchCwdRepo: null,
    jcodemunchKnownRepos: [],
    graphifyAvailable: false,
    graphifyGraphPath: null,
    detectedAt: Date.now(),
    ...overrides,
  };
}

describe('handlePreToolUse', () => {
  let cache: SessionCache;
  let config: HarnessConfig;

  beforeEach(() => {
    cache = new SessionCache();
    config = structuredClone(DEFAULT_CONFIG);
  });

  it('allows Read tool without interception', () => {
    cache.setEnvironment(makeEnv());
    const result = handlePreToolUse('Read', { file_path: '/some/file.ts' }, cache, config);
    expect(result).toBeNull(); // null = allow, no output
  });

  it('advises jcodemunch for Grep when indexed (first call)', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    const result = handlePreToolUse('Grep', { pattern: 'function' }, cache, config);
    expect(result).not.toBeNull();
    expect(msg(result)).toContain('jcodemunch');
    expect(msg(result)).toContain('ADVISE');
  });

  it('blocks sed -i regardless of environment', () => {
    cache.setEnvironment(makeEnv({ rtkAvailable: true, jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    const result = handlePreToolUse('Bash', { command: "sed -i 's/old/new/g' file.ts" }, cache, config);
    expect(result).not.toBeNull();
    expect(result).toMatchObject({ level: 'block' });
    expect(msg(result)).toContain('block');
    expect(msg(result)).toContain('Edit');
  });

  it('does not block awk that only compares values', () => {
    cache.setEnvironment(makeEnv());
    const result = handlePreToolUse('Bash', { command: "awk '$3 > 100 {print $1}' report.txt" }, cache, config);
    expect(result).toBeNull();
  });

  it('still blocks awk output redirected to a file', () => {
    cache.setEnvironment(makeEnv());
    const result = handlePreToolUse('Bash', { command: "awk '{print $1}' report.txt > out.txt" }, cache, config);
    expect(result).toMatchObject({ level: 'block' });
  });

  it('still blocks awk stderr redirected to a real file', () => {
    cache.setEnvironment(makeEnv());
    const result = handlePreToolUse('Bash', { command: "awk '{print $1}' report.txt 2> results.log" }, cache, config);
    expect(result).toMatchObject({ level: 'block' });
  });

  it('does not block awk reading a heredoc whose body contains a comparison', () => {
    cache.setEnvironment(makeEnv());
    const result = handlePreToolUse('Bash', { command: "awk '{print $1}' <<'EOF'\ncount > 5\nEOF" }, cache, config);
    expect(result).toBeNull();
  });

  it('advises rtk for grep when rtk available but rewrite declines', () => {
    cache.setEnvironment(makeEnv({ rtkAvailable: true, rtkPath: '/usr/bin/rtk' }));
    // Declining mock: without it this test spawned the real rtkPath and only
    // passed because the spawn failed (ENOENT), polluting the field diag log.
    const result = handlePreToolUse('Bash', { command: 'grep -r pattern .' }, cache, config, undefined, () => null);
    expect(result).not.toBeNull();
    expect(msg(result)).toContain('rtk');
  });

  it('counts an emitted rtk rewrite in the rtkRewrites counter', () => {
    cache.setEnvironment(makeEnv({ rtkAvailable: true, rtkPath: '/usr/bin/rtk' }));
    const result = handlePreToolUse(
      'Bash',
      { command: 'grep -r pattern .' },
      cache,
      config,
      undefined,
      () => ({ command: 'rtk grep -r pattern .', autoAllow: true }),
    );
    expect(result).toMatchObject({ type: 'rewrite', command: 'rtk grep -r pattern .' });
    expect(cache.getMetricCounters().rtkRewrites).toBe(1);
    // rtkCalls stays PostToolUse's counter (commands mentioning rtk) — the
    // PreToolUse hook must not double-increment it.
    expect(cache.getMetricCounters().rtkCalls).toBe(0);
  });

  it('does not count a python rewrite as an rtk rewrite', () => {
    cache.setEnvironment(makeEnv());
    cache.setPythonEnv({ venvPath: '/project/.venv', uvAvailable: false, uvPath: null, detectedAt: Date.now() });
    const result = handlePreToolUse(
      'Bash',
      { command: 'pytest tests/test_foo.py -v' },
      cache,
      config,
      '/project',
      { existsCheck: (p) => p === '/project/.venv/bin/pytest' },
    );
    expect(result).toMatchObject({ type: 'rewrite' });
    expect(cache.getMetricCounters().rtkRewrites).toBe(0);
  });

  it('returns null for pass-through tools', () => {
    cache.setEnvironment(makeEnv());
    const result = handlePreToolUse('Bash', { command: 'ls -la' }, cache, config);
    expect(result).toBeNull();
  });

  it('returns null for Edit tool (allowed)', () => {
    cache.setEnvironment(makeEnv());
    const result = handlePreToolUse('Edit', { file_path: '/some/file.ts' }, cache, config);
    expect(result).toBeNull();
  });

  it('advises jcodemunch for native Grep on first call', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    const result = handlePreToolUse('Grep', { pattern: 'test' }, cache, config);
    expect(result).not.toBeNull();
    expect(msg(result)).toContain('jcodemunch');
    expect(msg(result)).toContain('ADVISE');
  });

  it('suppresses jcodemunch advisory for native Grep on second call (first-occurrence)', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    // First call — advises
    handlePreToolUse('Grep', { pattern: 'test' }, cache, config);
    // Second call — suppressed
    const result = handlePreToolUse('Grep', { pattern: 'another' }, cache, config);
    expect(result).toBeNull();
  });

  it('re-advises on the 11th occurrence after 9 suppressions (periodic re-advisory)', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    // Call 1 — advises
    expect(handlePreToolUse('Grep', { pattern: 'p1' }, cache, config)).not.toBeNull();
    // Calls 2-10 — suppressed
    for (let call = 2; call <= 10; call++) {
      expect(handlePreToolUse('Grep', { pattern: `p${call}` }, cache, config)).toBeNull();
    }
    // Call 11 — re-advisory fires
    const readvisory = handlePreToolUse('Grep', { pattern: 'p11' }, cache, config);
    expect(readvisory).not.toBeNull();
    expect(msg(readvisory)).toContain('jcodemunch');
    // Call 12 — suppressed again
    expect(handlePreToolUse('Grep', { pattern: 'p12' }, cache, config)).toBeNull();
  });

  it('advises for native Read on code file when jcodemunch indexed (first call)', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    const result = handlePreToolUse('Read', { file_path: '/some/file.ts' }, cache, config);
    expect(result).not.toBeNull();
    expect(msg(result)).toContain('jcodemunch');
    expect(msg(result)).toContain('ADVISE');
  });

  it('suppresses native Read advisory on second call (first-occurrence)', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    handlePreToolUse('Read', { file_path: '/some/file.ts' }, cache, config);
    const result = handlePreToolUse('Read', { file_path: '/other/file.ts' }, cache, config);
    expect(result).toBeNull();
  });

  it('allows native Read on code file when jcodemunch not indexed', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: false }));
    const result = handlePreToolUse('Read', { file_path: '/some/file.ts' }, cache, config);
    expect(result).toBeNull();
  });

  it('allows native Read on non-code file', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    const result = handlePreToolUse('Read', { file_path: '/some/readme.txt' }, cache, config);
    expect(result).toBeNull();
  });

  it('allows native Read with offset (targeted re-read)', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    const result = handlePreToolUse('Read', { file_path: '/some/file.ts', offset: 10 }, cache, config);
    expect(result).toBeNull();
  });

  it('advises for native Grep when jcodemunch indexed (first call)', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    const result = handlePreToolUse('Grep', { pattern: 'function' }, cache, config);
    expect(result).not.toBeNull();
    expect(msg(result)).toContain('jcodemunch');
    expect(msg(result)).toContain('ADVISE');
  });

  it('suppresses Grep advisory on second call (first-occurrence)', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    handlePreToolUse('Grep', { pattern: 'function' }, cache, config);
    const result = handlePreToolUse('Grep', { pattern: 'another' }, cache, config);
    expect(result).toBeNull();
  });

  it('allows native Grep when jcodemunch not indexed', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: false }));
    const result = handlePreToolUse('Grep', { pattern: 'function' }, cache, config);
    expect(result).toBeNull();
  });

  it('advises for native Glob on code pattern when jcodemunch indexed (first call)', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    const result = handlePreToolUse('Glob', { pattern: '**/*.ts' }, cache, config);
    expect(result).not.toBeNull();
    expect(msg(result)).toContain('jcodemunch');
    expect(msg(result)).toContain('ADVISE');
  });

  it('suppresses Glob advisory on second call (first-occurrence)', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    handlePreToolUse('Glob', { pattern: '**/*.ts' }, cache, config);
    const result = handlePreToolUse('Glob', { pattern: '**/*.py' }, cache, config);
    expect(result).toBeNull();
  });

  it('allows native Glob when jcodemunch not indexed', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: false }));
    const result = handlePreToolUse('Glob', { pattern: '**/*.ts' }, cache, config);
    expect(result).toBeNull();
  });

  it('blocks rtk cat on code files', () => {
    cache.setEnvironment(makeEnv());
    const result = handlePreToolUse('Bash', { command: 'rtk cat /some/file.ts' }, cache, config);
    expect(result).not.toBeNull();
    expect(result).toMatchObject({ level: 'block' });
    expect(msg(result)).toContain('BLOCK');
    expect(msg(result)).toContain('jcodemunch');
  });

  it('allows rtk cat on non-code files', () => {
    cache.setEnvironment(makeEnv());
    const result = handlePreToolUse('Bash', { command: 'rtk cat /some/readme.txt' }, cache, config);
    expect(result).toBeNull();
  });

  it('config override suppresses native_read advice', () => {
    config.rules.tool_routing!.native_read = 'silent';
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    const result = handlePreToolUse('Read', { file_path: '/some/file.ts' }, cache, config);
    // silent enforcement still returns null (no output)
    expect(result).toBeNull();
  });

  it('config override blocks native_read advice', () => {
    config.rules.tool_routing!.native_read = 'block';
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    const result = handlePreToolUse('Read', { file_path: '/some/file.ts' }, cache, config);
    expect(result).not.toBeNull();
    expect(result).toMatchObject({ level: 'block' });
    expect(msg(result)).toContain('BLOCK');
  });

  // Python environment rewrite tests
  it('rewrites pytest command when venv available and .py file in args', () => {
    cache.setEnvironment(makeEnv());
    cache.setPythonEnv({ venvPath: '/project/.venv', uvAvailable: false, uvPath: null, detectedAt: Date.now() });
    const result = handlePreToolUse(
      'Bash',
      { command: 'pytest tests/test_foo.py -v' },
      cache,
      config,
      '/project',
      { existsCheck: (p) => p === '/project/.venv/bin/pytest' },
    );
    expect(result).not.toBeNull();
    expect(result).toEqual({ type: 'rewrite', command: '.venv/bin/pytest tests/test_foo.py -v', original: 'pytest tests/test_foo.py -v', autoAllow: false });
  });

  it('rewrites to uv run when no venv but uv available and .py file in args', () => {
    cache.setEnvironment(makeEnv());
    cache.setPythonEnv({ venvPath: null, uvAvailable: true, uvPath: '/usr/bin/uv', detectedAt: Date.now() });
    const result = handlePreToolUse(
      'Bash',
      { command: 'pytest tests/test_foo.py -v' },
      cache,
      config,
      '/project',
      { existsCheck: () => false },
    );
    expect(result).not.toBeNull();
    expect(result).toEqual({ type: 'rewrite', command: 'uv run pytest tests/test_foo.py -v', original: 'pytest tests/test_foo.py -v', autoAllow: false });
  });

  it.each([
    ['a venv binary', { venvPath: '/project/.venv', uvAvailable: false, uvPath: null }, '.venv/bin/pip install requests'],
    ['uv run', { venvPath: null, uvAvailable: true, uvPath: '/usr/bin/uv' }, 'uv run pip install requests'],
  ])('leaves the permission decision to Claude Code when rewriting through %s', (_label, pythonEnv, command) => {
    // The rewrite resolves the binary. It does not also approve the command:
    // an install or a `python -c` would then run without a prompt.
    cache.setEnvironment(makeEnv());
    cache.setPythonEnv({ ...pythonEnv, detectedAt: Date.now() });
    const result = handlePreToolUse('Bash', { command: 'pip install requests' }, cache, config, '/project', { existsCheck: () => true });
    expect(result).toEqual({ type: 'rewrite', command, original: 'pip install requests', autoAllow: false });
  });

  it.each([
    'python -c "print(1)"',
    'python3 scripts/report.py',
    'pip3 install requests',
    'pytest tests/test_foo.py',
    'ruff check .',
    'uv sync',
    'poetry install',
  ])('approves no python-env rewrite, whichever tool it is: %s', (command) => {
    // Tools that manage their own environment are never wrapped in `uv run`,
    // so with no venv binary there is no python-env rewrite for them at all.
    const selfManaging = /^(uv|poetry|hatch|tox|nox)\b/.test(command);
    for (const [pythonEnv, hasRewrite] of [
      [{ venvPath: '/project/.venv', uvAvailable: false, uvPath: null }, true],
      [{ venvPath: null, uvAvailable: true, uvPath: '/usr/bin/uv' }, !selfManaging],
    ] as const) {
      cache.setEnvironment(makeEnv());
      cache.setPythonEnv({ ...pythonEnv, detectedAt: Date.now() });
      const result = handlePreToolUse('Bash', { command }, cache, config, '/project', { existsCheck: () => true });
      if (hasRewrite) {
        expect(result).toMatchObject({ type: 'rewrite', original: command, autoAllow: false });
      } else {
        expect(result).toBeNull();
      }
    }
  });

  it('does not rewrite when no .py file in command', () => {
    cache.setEnvironment(makeEnv());
    cache.setPythonEnv({ venvPath: '/project/.venv', uvAvailable: false, uvPath: null, detectedAt: Date.now() });
    const result = handlePreToolUse(
      'Bash',
      { command: 'git add src/store.py' },
      cache,
      config,
      '/project',
      { existsCheck: () => true },
    );
    expect(result).toBeNull();
  });

  it('does not rewrite compound commands', () => {
    cache.setEnvironment(makeEnv());
    cache.setPythonEnv({ venvPath: null, uvAvailable: true, uvPath: '/usr/bin/uv', detectedAt: Date.now() });
    const result = handlePreToolUse(
      'Bash',
      { command: 'pytest tests/test_foo.py && git add src/store.py' },
      cache,
      config,
      '/project',
      { existsCheck: () => false },
    );
    expect(result).toBeNull();
  });

  it('does not rewrite when no python env cached', () => {
    cache.setEnvironment(makeEnv());
    const result = handlePreToolUse(
      'Bash',
      { command: 'pytest tests/test_foo.py -v' },
      cache,
      config,
      '/project',
    );
    expect(result).toBeNull();
  });
});

describe('scout_explore advisory', () => {
  let cache: SessionCache;
  let config: HarnessConfig;

  beforeEach(() => {
    cache = new SessionCache();
    config = structuredClone(DEFAULT_CONFIG);
  });

  it('advises scout for Agent Explore when jcodemunch available and indexed (first call)', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    const result = handlePreToolUse('Agent', { subagent_type: 'Explore', prompt: 'find auth files' }, cache, config);
    expect(result).not.toBeNull();
    expect(msg(result)).toContain('scout');
    expect(msg(result)).toContain('ADVISE');
  });

  it('advises typed-agent enforcement for a general-purpose Agent dispatch during sdd+', () => {
    cache.setEnvironment(makeEnv());
    cache.setPhase('sdd+');
    const result = handlePreToolUse('Agent', { subagent_type: 'general-purpose', prompt: 'do the task' }, cache, config);
    expect(result).not.toBeNull();
    expect(msg(result)).toContain('Typed-agent enforcement');
    expect(msg(result)).toContain('implementer');
  });

  it('does not apply typed-agent enforcement to an Explore dispatch during sdd+', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    cache.setPhase('sdd+');
    const result = handlePreToolUse('Agent', { subagent_type: 'Explore', prompt: 'map code' }, cache, config);
    // Explore is a typed dispatch — scout_explore may advise, but the typed-agent gate must not fire.
    expect(msg(result)).not.toContain('Typed-agent enforcement');
  });

  it('steers to spec-reviewer/code-reviewer for a general-purpose dispatch during review+', () => {
    cache.setEnvironment(makeEnv());
    cache.setPhase('review+');
    const result = handlePreToolUse('Agent', { subagent_type: 'general-purpose', prompt: 'review it' }, cache, config);
    expect(msg(result)).toContain('Typed-agent enforcement');
    expect(msg(result)).toMatch(/spec-reviewer|code-reviewer/);
  });

  it('suppresses scout advisory for Agent Explore on second call (first-occurrence)', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    handlePreToolUse('Agent', { subagent_type: 'Explore', prompt: 'find auth files' }, cache, config);
    const result = handlePreToolUse('Agent', { subagent_type: 'Explore', prompt: 'find config files' }, cache, config);
    expect(result).toBeNull();
  });

  it('advises scout for Agent Explore when jcodemunch available but NOT indexed (first call)', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: false }));
    const result = handlePreToolUse('Agent', { subagent_type: 'Explore', prompt: 'map the codebase' }, cache, config);
    expect(result).not.toBeNull();
    expect(msg(result)).toContain('scout');
    expect(msg(result)).toContain('ADVISE');
  });

  it('falls through to file_discovery advisory when jcodemunch not available but rtk available', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: false, rtkAvailable: true, rtkPath: '/usr/bin/rtk' }));
    const result = handlePreToolUse('Agent', { subagent_type: 'Explore', prompt: 'find tests' }, cache, config);
    expect(result).not.toBeNull();
    expect(msg(result)).toContain('rtk find');
    expect(result).not.toContain('scout');
  });

  it('falls through to file_discovery advisory when neither available', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: false, rtkAvailable: false }));
    const result = handlePreToolUse('Agent', { subagent_type: 'Explore', prompt: 'find config' }, cache, config);
    expect(result).not.toBeNull();
    expect(msg(result)).toContain('Glob');
    expect(result).not.toContain('scout');
  });

  it('allows Agent with general-purpose subagent (pass through)', () => {
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    const result = handlePreToolUse('Agent', { subagent_type: 'general-purpose', prompt: 'fix the bug' }, cache, config);
    expect(result).toBeNull();
  });

  it('respects block enforcement for scout_explore', () => {
    config.rules.tool_routing!.scout_explore = 'block';
    cache.setEnvironment(makeEnv({ jcodemunchAvailable: true, jcodemunchCwdIndexed: true }));
    const result = handlePreToolUse('Agent', { subagent_type: 'Explore', prompt: 'find auth' }, cache, config);
    expect(result).not.toBeNull();
    expect(result).toMatchObject({ level: 'block' });
    expect(msg(result)).toContain('BLOCK');
    expect(msg(result)).toContain('scout');
  });
});

describe('handlePreToolUse with file-backed cache (long-running session)', () => {
  // Regression for the field failure where a >4h session lost its cached
  // environment: SessionCache.load() cleared the stale env, handlePreToolUse
  // fell back to defaultEnv() (rtkAvailable: false), and every rtk rewrite
  // silently stopped for the rest of the session. The hook must keep routing
  // on the last-known-good environment.
  let testCwd: string;
  let config: HarnessConfig;

  beforeEach(() => {
    testCwd = mkdtempSync(join(tmpdir(), 'rig-hook-test-'));
    config = structuredClone(DEFAULT_CONFIG);
  });

  afterEach(() => {
    const path = sessionCachePath(testCwd);
    if (existsSync(path)) unlinkSync(path);
    rmSync(testCwd, { recursive: true, force: true });
  });

  it('still rewrites via rtk after the env TTL expires mid-session', () => {
    // Session-start persisted the environment 5 hours ago
    const writer = new SessionCache(testCwd);
    writer.setEnvironment(makeEnv({
      rtkAvailable: true,
      rtkPath: '/usr/bin/rtk',
      detectedAt: Date.now() - 5 * 60 * 60 * 1000,
    }));

    // A later hook invocation loads the cache from disk
    const cache = new SessionCache(testCwd);
    const execRewrite = vi.fn(() => ({ command: 'rtk grep -r pattern .', autoAllow: true }));
    const result = handlePreToolUse(
      'Bash',
      { command: 'grep -r pattern .' },
      cache,
      config,
      testCwd,
      execRewrite,
    );

    expect(execRewrite).toHaveBeenCalled();
    expect(result).toEqual({
      type: 'rewrite',
      command: 'rtk grep -r pattern .',
      original: 'grep -r pattern .',
      autoAllow: true,
    });
  });
});

describe('handlePreToolUse test-scope check', () => {
  let cache: SessionCache;
  let config: HarnessConfig;

  beforeEach(() => {
    cache = new SessionCache();
    cache.setEnvironment(makeEnv());
    config = structuredClone(DEFAULT_CONFIG);
  });

  it('advises scoped run for full-suite command during tdd+ phase', () => {
    cache.setPhase('tdd+');
    cache.addEditedFile('src/router/resolver.ts', 'source');

    const result = handlePreToolUse('Bash', { command: 'npx vitest run' }, cache, config);
    expect(result).not.toBeNull();
    expect(msg(result)).toContain('[ADVISE]');
    expect(msg(result)).toContain('TEST SCOPE');
    expect(msg(result)).toContain('tests/router/resolver.test.ts');
  });

  it('advises scoped run for npm test during sdd+ phase', () => {
    cache.setPhase('sdd+');
    cache.addEditedFile('src/enforcement/test-scope.ts', 'source');

    const result = handlePreToolUse('Bash', { command: 'npm test' }, cache, config);
    expect(result).not.toBeNull();
    expect(msg(result)).toContain('TEST SCOPE');
    expect(msg(result)).toContain('npm test -- tests/enforcement/test-scope.test.ts');
  });

  it('blocks full-suite run when config says block', () => {
    cache.setPhase('tdd+');
    cache.addEditedFile('src/router/resolver.ts', 'source');
    config.rules.test_scope = { enforcement: 'block', allowed_unscoped: [] };

    const result = handlePreToolUse('Bash', { command: 'npx vitest run' }, cache, config);
    expect(result).not.toBeNull();
    expect(msg(result)).toContain('[BLOCK]');
  });

  it('passes through full-suite run when no phase is set', () => {
    cache.addEditedFile('src/router/resolver.ts', 'source');

    const result = handlePreToolUse('Bash', { command: 'npx vitest run' }, cache, config);
    expect(result).toBeNull();
  });

  it('passes through full-suite run during verify+ phase', () => {
    cache.setPhase('verify+');
    cache.addEditedFile('src/router/resolver.ts', 'source');

    const result = handlePreToolUse('Bash', { command: 'npx vitest run' }, cache, config);
    expect(result).toBeNull();
  });

  it('passes through scoped test runs during tdd+ phase', () => {
    cache.setPhase('tdd+');
    cache.addEditedFile('src/router/resolver.ts', 'source');

    const result = handlePreToolUse(
      'Bash',
      { command: 'npx vitest run tests/router/resolver.test.ts' },
      cache,
      config,
    );
    expect(result).toBeNull();
  });

  it('passes through full-suite run when no source edits are cached', () => {
    cache.setPhase('tdd+');

    const result = handlePreToolUse('Bash', { command: 'npx vitest run' }, cache, config);
    expect(result).toBeNull();
  });

  it('repeats the advisory on every unscoped run (no first-occurrence suppression)', () => {
    cache.setPhase('tdd+');
    cache.addEditedFile('src/router/resolver.ts', 'source');

    const first = handlePreToolUse('Bash', { command: 'npx vitest run' }, cache, config);
    const second = handlePreToolUse('Bash', { command: 'npx vitest run' }, cache, config);
    expect(msg(first)).toContain('TEST SCOPE');
    expect(msg(second)).toContain('TEST SCOPE');
  });

  describe('jcodemunch divert (Step 2.5)', () => {
    const bigExists = (p: string) => p === '/x/big.ts';
    const bigStat = () => ({ size: 20000, isFile: true });
    const jmEnv = () => makeEnv({ rtkAvailable: true, rtkPath: '/usr/bin/rtk', jcodemunchAvailable: true, jcodemunchCwdIndexed: true });

    it('diverts a big cat to a jcodemunch advisory and does NOT reach rtk', () => {
      cache.setEnvironment(jmEnv());
      const rtkMustNotRun = (): never => { throw new Error('rtk execRewrite must not be called on a divert'); };
      const result = handlePreToolUse('Bash', { command: 'cat /x/big.ts' }, cache, config, undefined, {
        execRewrite: rtkMustNotRun, existsCheck: bigExists, statCheck: bigStat,
      });
      expect(result).toMatchObject({ level: 'advise' });
      expect(msg(result)).toContain('mcp__jcodemunch__get_file_outline');
      expect(msg(result)).toContain('big-file outline');
    });

    it('falls through to rtk on a suppressed divert turn', () => {
      cache.setEnvironment(jmEnv());
      const opts = { execRewrite: () => ({ command: 'rtk cat /x/big.ts', autoAllow: true }), existsCheck: bigExists, statCheck: bigStat };
      expect(handlePreToolUse('Bash', { command: 'cat /x/big.ts' }, cache, config, undefined, opts)).toMatchObject({ level: 'advise' }); // 1st: divert
      // 2nd + 3rd suppressed → rtk rewrite returned
      for (let i = 0; i < 2; i++) {
        expect(handlePreToolUse('Bash', { command: 'cat /x/big.ts' }, cache, config, undefined, opts)).toMatchObject({ type: 'rewrite' });
      }
    });

    it('blocks at jcodemunch_divert: block', () => {
      cache.setEnvironment(jmEnv());
      config.rules.tool_routing.jcodemunch_divert = 'block';
      const result = handlePreToolUse('Bash', { command: 'cat /x/big.ts' }, cache, config, undefined, { existsCheck: bigExists, statCheck: bigStat });
      expect(result).toMatchObject({ level: 'block' });
    });

    it('block level is never suppressed (blocks on every call)', () => {
      cache.setEnvironment(jmEnv());
      config.rules.tool_routing.jcodemunch_divert = 'block';
      const first = handlePreToolUse('Bash', { command: 'cat /x/big.ts' }, cache, config, undefined, { existsCheck: bigExists, statCheck: bigStat });
      const second = handlePreToolUse('Bash', { command: 'cat /x/big.ts' }, cache, config, undefined, { existsCheck: bigExists, statCheck: bigStat });
      expect(first).toMatchObject({ level: 'block' });
      expect(second).toMatchObject({ level: 'block' });
    });

    it('falls through to rtk when jcodemunch_divert is silent', () => {
      cache.setEnvironment(jmEnv());
      config.rules.tool_routing.jcodemunch_divert = 'silent';
      const result = handlePreToolUse('Bash', { command: 'cat /x/big.ts' }, cache, config, undefined, {
        execRewrite: () => ({ command: 'rtk cat /x/big.ts', autoAllow: true }), existsCheck: bigExists, statCheck: bigStat,
      });
      expect(result).toMatchObject({ type: 'rewrite' });
    });

    it('does not divert when jcodemunch is not ready (rtk runs)', () => {
      cache.setEnvironment(makeEnv({ rtkAvailable: true, rtkPath: '/usr/bin/rtk', jcodemunchAvailable: true, jcodemunchCwdIndexed: false }));
      const result = handlePreToolUse('Bash', { command: 'cat /x/big.ts' }, cache, config, undefined, {
        execRewrite: () => ({ command: 'rtk cat /x/big.ts', autoAllow: true }), existsCheck: bigExists, statCheck: bigStat,
      });
      expect(result).toMatchObject({ type: 'rewrite' });
    });

    it('does not divert a low-value grep (rtk runs)', () => {
      cache.setEnvironment(jmEnv());
      const result = handlePreToolUse('Bash', { command: 'grep -r TODO .' }, cache, config, undefined, {
        execRewrite: () => ({ command: 'rtk grep TODO .', autoAllow: true }),
      });
      expect(result).toMatchObject({ type: 'rewrite' });
    });

    it('diverts an identifier grep to search_symbols and does NOT reach rtk', () => {
      cache.setEnvironment(jmEnv());
      const rtkMustNotRun = (): never => { throw new Error('rtk execRewrite must not be called on a divert'); };
      const result = handlePreToolUse('Bash', { command: 'grep -r calculateScore src/' }, cache, config, undefined, {
        execRewrite: rtkMustNotRun, existsCheck: bigExists, statCheck: bigStat,
      });
      expect(result).toMatchObject({ level: 'advise' });
      expect(msg(result)).toContain('mcp__jcodemunch__search_symbols');
      expect(msg(result)).toContain('symbol search');
    });

    it('does not divert a compound command (Step 2.5 skipped → pass-through)', () => {
      cache.setEnvironment(jmEnv());
      const result = handlePreToolUse('Bash', { command: 'cat /x/big.ts && cat /y/big.ts' }, cache, config, undefined, { existsCheck: bigExists, statCheck: bigStat });
      expect(result).toBeNull();
    });
  });
});

describe('rtk rewrite of compound Bash commands (Step 3)', () => {
  let cache: SessionCache;
  let config: HarnessConfig;

  beforeEach(() => {
    cache = new SessionCache();
    config = structuredClone(DEFAULT_CONFIG);
    cache.setEnvironment(makeEnv({ rtkAvailable: true, rtkPath: '/usr/bin/rtk' }));
  });

  afterEach(() => {
    const p = sessionCachePath(process.cwd());
    if (existsSync(p)) unlinkSync(p);
  });

  it('hands a pipeline to rtk and keeps the exit-3 no-auto-allow verdict', () => {
    const seen: string[][] = [];
    const result = handlePreToolUse('Bash', { command: 'grep -rn foo src | head -20' }, cache, config, undefined, (_p, a) => {
      seen.push(a);
      return { command: 'rtk grep -rn foo src | head -20', autoAllow: false };
    });
    expect(seen).toEqual([['rewrite', 'grep -rn foo src | head -20']]);
    expect(result).toMatchObject({
      type: 'rewrite',
      command: 'rtk grep -rn foo src | head -20',
      original: 'grep -rn foo src | head -20',
      autoAllow: false,
    });
  });

  it('auto-allows a && chain when rtk exits 0', () => {
    const result = handlePreToolUse('Bash', { command: 'ls src && cat README.md' }, cache, config, undefined,
      () => ({ command: 'rtk ls src && rtk read README.md', autoAllow: true }));
    expect(result).toMatchObject({ type: 'rewrite', command: 'rtk ls src && rtk read README.md', autoAllow: true });
  });

  it('offers a compound command that does not start with an rtk-handled binary', () => {
    const result = handlePreToolUse('Bash', { command: 'cd src && grep -rn foo .' }, cache, config, undefined,
      () => ({ command: 'cd src && rtk grep -rn foo .', autoAllow: false }));
    expect(result).toMatchObject({ type: 'rewrite', command: 'cd src && rtk grep -rn foo .' });
  });

  it('passes the compound command through when rtk declines (exit 1)', () => {
    const result = handlePreToolUse('Bash', { command: 'npm test 2>&1 | tail -20' }, cache, config, undefined, () => null);
    expect(result).toBeNull();
    expect(cache.getMetricCounters().rtkRewrites).toBe(0);
  });

  it('counts a compound rewrite in the rtkRewrites counter', () => {
    handlePreToolUse('Bash', { command: 'ls src && cat README.md' }, cache, config, undefined,
      () => ({ command: 'rtk ls src && rtk read README.md', autoAllow: true }));
    expect(cache.getMetricCounters().rtkRewrites).toBe(1);
  });

  it('never hands a multi-line command (heredoc / script) to rtk', () => {
    const mustNotRun = (): never => { throw new Error('rtk rewrite must not be called for a newline command'); };
    const heredoc = 'git commit -F - <<EOF\nmsg\nEOF';
    expect(handlePreToolUse('Bash', { command: heredoc }, cache, config, undefined, mustNotRun)).not.toMatchObject({ type: 'rewrite' });
    const script = 'ls src\ngrep foo bar | head';
    expect(handlePreToolUse('Bash', { command: script }, cache, config, undefined, mustNotRun)).not.toMatchObject({ type: 'rewrite' });
  });

  it('still blocks a destructive segment instead of rewriting', () => {
    const mustNotRun = (): never => { throw new Error('rtk rewrite must not run when a block applies'); };
    const result = handlePreToolUse('Bash', { command: 'echo ok && sed -i s/a/b/ f' }, cache, config, undefined, mustNotRun);
    expect(result).toMatchObject({ level: 'block' });
    expect(cache.getMetricCounters().rtkRewrites).toBe(0);
  });
});
