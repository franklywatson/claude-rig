import { describe, it, expect } from 'vitest';
import { feedsProgram, rewriteNeedsMissingBinary, makeBinaryOnPath } from '../../src/router/rtk-guard.js';
import { tryRtkRewrite, handlePreToolUse, type ExecRewriteFn } from '../../src/router/hook.js';
import { SessionCache } from '../../src/session/cache.js';
import { DEFAULT_CONFIG } from '../../src/config.js';
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// rtk filters output for a reader, not a parser: `rtk git log` caps at 10-50
// commits, `rtk diff` prints "[ok] Files are identical" where diff prints
// nothing. When the output goes to a program or a file, rig must not rewrite.

describe('feedsProgram', () => {
  it.each([
    'git log --all --pretty=format: --raw --no-abbrev -- templates',
    'git log --format=%H',
    'git log --pretty="format:%H %s"',
    'git status --porcelain',
    'git status --porcelain=v2',
    'git diff --name-only HEAD',
    'git diff --name-status HEAD',
    'git diff --numstat',
    'git ls-files -z',
    'find . -name x --null',
  ])('machine-readable flag: %s', (cmd) => {
    expect(feedsProgram(cmd)).toBe(true);
  });

  it.each([
    'git log --oneline | wc -l',
    'git log | grep fix',
    'cat package.json | jq .version',
    'find . -name "*.ts" | xargs wc -l',
    'git log --oneline | head -5 | sort',
    'cd src && git log | wc -l',
  ])('pipes into a processing program: %s', (cmd) => {
    expect(feedsProgram(cmd)).toBe(true);
  });

  it.each([
    'git log > out.txt',
    'git log >> out.txt',
    'diff a b &> out.txt',
    'git log 1> out.txt',
  ])('stdout redirected to a file: %s', (cmd) => {
    expect(feedsProgram(cmd)).toBe(true);
  });

  it.each([
    'echo $(git log --oneline)',
    'n=`git log --oneline`',
    'test -z "$(diff a b)"',
  ])('command substitution: %s', (cmd) => {
    expect(feedsProgram(cmd)).toBe(true);
  });

  it.each([
    'git log --oneline',
    'git status',
    'git diff HEAD',
    'diff a b',
    'grep -rn foo src | head -20',
    'git log | tail -5',
    'git log 2>/dev/null',
    'git log 2>&1 | head',
    'git log > /dev/null',
    'cd src && grep -rn foo .',
    "grep -rn '$(x)' src",
    "grep -rn 'a | wc' src",
    "grep -rn '--raw' src",
    'cat a.txt',
  ])('agent-facing output: %s', (cmd) => {
    expect(feedsProgram(cmd)).toBe(false);
  });
});

describe('rewriteNeedsMissingBinary', () => {
  const none = () => false;
  const all = () => true;
  it('flags rtk rg when rg is not an executable on PATH', () => {
    expect(rewriteNeedsMissingBinary('rtk rg -n foo src', none)).toBe(true);
    expect(rewriteNeedsMissingBinary('cd x && rtk rg foo', none)).toBe(true);
  });
  it('allows rtk rg when rg is on PATH', () => {
    expect(rewriteNeedsMissingBinary('rtk rg -n foo src', all)).toBe(false);
  });
  it('ignores rewrites that do not need rg', () => {
    expect(rewriteNeedsMissingBinary('rtk grep -rn foo src', none)).toBe(false);
  });
});

describe('makeBinaryOnPath', () => {
  it('finds an executable file in a PATH directory and not a missing one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rig-path-'));
    const bin = join(dir, 'fakebin');
    writeFileSync(bin, '#!/bin/sh\n');
    chmodSync(bin, 0o755);
    writeFileSync(join(dir, 'notexec'), 'x');
    const onPath = makeBinaryOnPath(dir);
    expect(onPath('fakebin')).toBe(true);
    expect(onPath('notexec')).toBe(false);
    expect(onPath('missing')).toBe(false);
  });
});

const rewriteAll: ExecRewriteFn = (_p, args) => ({
  command: args[1].replace(/\b(git|diff|rg|grep|cat|find)\b/g, 'rtk $1'),
  autoAllow: false,
});

describe('tryRtkRewrite guards', () => {
  it('does not rewrite a command whose output feeds a program', () => {
    expect(tryRtkRewrite('git log --oneline | wc -l', '/usr/bin/rtk', rewriteAll)).toBeNull();
    expect(tryRtkRewrite('git status --porcelain', '/usr/bin/rtk', rewriteAll)).toBeNull();
  });
  it('still rewrites agent-facing commands', () => {
    expect(tryRtkRewrite('git log --oneline', '/usr/bin/rtk', rewriteAll)).toEqual({ command: 'rtk git log --oneline', autoAllow: false });
  });
  it('drops an rtk rg rewrite when rg is not on PATH', () => {
    expect(tryRtkRewrite('rg -n foo src', '/usr/bin/rtk', rewriteAll, () => false)).toBeNull();
    expect(tryRtkRewrite('rg -n foo src', '/usr/bin/rtk', rewriteAll, () => true)).toEqual({ command: 'rtk rg -n foo src', autoAllow: false });
  });
});

describe('handlePreToolUse: data-output commands pass through unrewritten', () => {
  function cache(): SessionCache {
    const c = new SessionCache();
    c.setEnvironment({
      rtkAvailable: true, rtkPath: '/usr/bin/rtk',
      jcodemunchAvailable: false, jcodemunchCwdIndexed: false, jcodemunchCwdRepo: null, jcodemunchKnownRepos: [],
      graphifyAvailable: false, graphifyGraphPath: null, detectedAt: Date.now(),
    });
    return c;
  }
  const isRewrite = (r: unknown) => (r as { type?: string } | null)?.type === 'rewrite';
  it('still rewrites an agent-facing git log (control)', () => {
    const r = handlePreToolUse('Bash', { command: 'git log --oneline' }, cache(), DEFAULT_CONFIG, '/tmp', { execRewrite: rewriteAll });
    expect(isRewrite(r)).toBe(true);
  });
  it('returns no rewrite for git log piped to wc', () => {
    const r = handlePreToolUse('Bash', { command: 'git log --oneline | wc -l' }, cache(), DEFAULT_CONFIG, '/tmp', { execRewrite: rewriteAll });
    expect(isRewrite(r)).toBe(false);
  });
  it('returns no rewrite for rg when rg is missing from PATH', () => {
    const r = handlePreToolUse('Bash', { command: 'rg -n foo src' }, cache(), DEFAULT_CONFIG, '/tmp', { execRewrite: rewriteAll, binaryOnPath: () => false });
    expect(isRewrite(r)).toBe(false);
  });
});
