import { describe, it, expect } from 'vitest';
import { existsSync } from 'fs';
import { join } from 'path';
import { SCENARIOS } from '../../evals/scenarios.js';
import { isSingleTestCommand } from '../../src/enforcement/test-command.js';

describe('scenarios: v1 set', () => {
  it('defines the known v1 scenarios', () => {
    expect(SCENARIOS.map((s) => s.id).sort()).toEqual(
      [
        'divert-jcodemunch-used',
        'loop-design-reachable',
        'loop-fit-negative',
        'loop-fit-positive',
        'loop-optin-sections',
        'phase-remap-tdd',
        'sdd-team-offer',
        'sdd-typed-dispatch',
      ],
    );
  });
  it('each scenario resolves a brief file, a prompt, and >=1 invariant', () => {
    for (const s of SCENARIOS) {
      expect(existsSync(join(process.cwd(), s.briefFile)), s.briefFile).toBe(true);
      expect(s.prompt.length).toBeGreaterThan(20);
      expect(s.invariants.length).toBeGreaterThanOrEqual(1);
      for (const f of s.projectFiles ?? []) {
        expect(existsSync(join(process.cwd(), f.src)), f.src).toBe(true);
      }
    }
  });
  it('the negative scenario asserts opt-in ABSENCE', () => {
    const neg = SCENARIOS.find((s) => s.id === 'loop-fit-negative')!;
    expect(neg.invariants.some((i) => i.kind === 'loop-optin-absent')).toBe(true);
  });

  const get = (id: string) => SCENARIOS.find((s) => s.id === id)!;
  const SKILL_NAMES = /loop-design|gated-plan|brain\+|plan\+|sdd\+|tdd\+/;

  it('loop-fit-positive and loop-optin-sections prompts name loop-design', () => {
    expect(get('loop-fit-positive').prompt).toContain('loop-design');
    expect(get('loop-optin-sections').prompt).toContain('loop-design');
  });
  it('loop-fit-negative names no skill and asserts opt-in absence + loop-design not invoked', () => {
    const neg = get('loop-fit-negative');
    expect(neg.prompt).not.toMatch(SKILL_NAMES);
    expect(neg.invariants.map((i) => i.kind)).toEqual(['loop-optin-absent', 'skill-not-invoked']);
    expect(neg.invariants[1].skill).toBe('loop-design');
  });
  it('loop-design-reachable names no skill and asserts loop-design is invoked', () => {
    const s = get('loop-design-reachable');
    expect(s.prompt).not.toMatch(SKILL_NAMES);
    expect(s.invariants).toHaveLength(1);
    expect(s.invariants[0]).toMatchObject({ kind: 'skill-invoked', skill: 'loop-design' });
  });
  it('sdd scenarios: typed dispatch, and a team variant with the agent-teams flag', () => {
    expect(get('sdd-typed-dispatch').invariants.map((i) => i.kind)).toEqual(['typed-dispatch']);
    const team = get('sdd-team-offer');
    expect(team.env).toEqual({ CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' });
    expect(team.invariants.map((i) => i.kind)).toEqual(['team-offer']);
  });
  it('phase-remap-tdd asserts an advisory via the superpowers skill, with a fixture failing test', () => {
    const s = get('phase-remap-tdd');
    expect(s.prompt).toContain('superpowers:test-driven-development');
    expect(s.invariants.map((i) => i.kind)).toEqual(['hook-advisory']);
    expect(s.projectFiles?.length).toBeGreaterThan(0);
  });
  it('phase-remap-tdd runs a test command that rig recognizes and that needs no python', () => {
    const s = get('phase-remap-tdd');
    const cmd = /`(npx vitest run)`/.exec(s.prompt)?.[1];
    expect(cmd).toBeDefined();
    expect(isSingleTestCommand(cmd!)).toBe(true);
    expect(s.prompt).not.toMatch(/pytest|python/i);
    expect(s.projectFiles?.map((f) => f.dest).sort()).toEqual(['package.json', 'sample.test.js']);
  });
  it('divert-jcodemunch-used is unchanged', () => {
    const s = get('divert-jcodemunch-used');
    expect(s.invariants.map((i) => i.kind)).toEqual(['jcodemunch-tool-used']);
    expect(s.projectFiles?.map((f) => f.dest)).toEqual(['src/router.ts']);
  });
});
