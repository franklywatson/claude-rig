import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Contract-drift detector for the installed superpowers plugin: rig maps these
 * skill names to chain phases (SKILL_PHASE_MAP), so a rename upstream would
 * silently stop the phase from being set. Skipped when the plugin is absent.
 */

function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(n => parseInt(n, 10) || 0);
  const pb = b.split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function findSkillsDir(): string | null {
  const cache = join(homedir(), '.claude', 'plugins', 'cache');
  if (!existsSync(cache)) return null;
  let best: { dir: string; version: string } | null = null;
  for (const marketplace of readdirSync(cache)) {
    const base = join(cache, marketplace, 'superpowers');
    if (!existsSync(base)) continue;
    for (const version of readdirSync(base)) {
      const dir = join(base, version, 'skills');
      if (existsSync(dir) && (!best || compareVersions(version, best.version) > 0)) best = { dir, version };
    }
  }
  return best?.dir ?? null;
}

const SKILLS_DIR = findSkillsDir();
const MAPPED = ['test-driven-development', 'executing-plans', 'subagent-driven-development'];

describe.skipIf(!SKILLS_DIR)('superpowers skill names rig maps to phases', () => {
  it.each(MAPPED)('%s exists with a matching frontmatter name', skill => {
    const path = join(SKILLS_DIR!, skill, 'SKILL.md');
    expect(existsSync(path)).toBe(true);
    const front = readFileSync(path, 'utf-8').match(/^---\n([\s\S]*?)\n---/);
    expect(front).not.toBeNull();
    expect(front![1]).toMatch(new RegExp('^name:\\s*["\']?' + skill + '["\']?\\s*$', 'm'));
  });
});
