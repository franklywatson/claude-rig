import { describe, it, expect } from 'vitest';
import { isInProject } from '../../src/enforcement/project-scope.js';

const ROOT = '/work/proj';

describe('isInProject', () => {
  const none = () => false;

  it('accepts files inside the root, absolute or relative', () => {
    expect(isInProject('/work/proj/src/a.ts', ROOT, none)).toBe(true);
    expect(isInProject('src/a.ts', ROOT, none)).toBe(true);
  });

  it('rejects files outside the root, including sibling prefixes', () => {
    expect(isInProject('/private/tmp/x/scratchpad/gate.sh', ROOT, none)).toBe(false);
    expect(isInProject('/work/proj-other/src/a.ts', ROOT, none)).toBe(false);
    expect(isInProject('../elsewhere/a.ts', ROOT, none)).toBe(false);
  });

  it('rejects files under conventional worktree directories', () => {
    expect(isInProject('/work/proj/.worktrees/feat-x/src/a.ts', ROOT, none)).toBe(false);
    expect(isInProject('/work/proj/.claude/worktrees/agent-1/src/a.ts', ROOT, none)).toBe(false);
  });

  it('rejects files below an ancestor directory holding a .git entry', () => {
    const exists = (p: string) => p === '/work/proj/vendor/lib/.git';
    expect(isInProject('/work/proj/vendor/lib/src/a.ts', ROOT, exists)).toBe(false);
    expect(isInProject('/work/proj/vendor/other/a.ts', ROOT, exists)).toBe(true);
  });

  it('does not treat the project root own .git as nested', () => {
    const exists = (p: string) => p === '/work/proj/.git';
    expect(isInProject('/work/proj/src/a.ts', ROOT, exists)).toBe(true);
  });
});
