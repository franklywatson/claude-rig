import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const TEMPLATES = join(process.cwd(), 'templates');

function read(rel: string): string {
  return readFileSync(join(TEMPLATES, rel), 'utf-8');
}

describe('agent templates', () => {
  it('code-reviewer is read-only, marked, and explicit-dispatch', () => {
    const content = read('agents/code-reviewer.md');
    expect(content).toContain('<!-- rig-generated -->');
    expect(content).toContain('name: code-reviewer');
    expect(content).toContain('Do not invoke proactively');
    expect(content).toMatch(/tools: "[^"]+"/);
    expect(content).not.toMatch(/tools: "[^"]*Edit/);
    expect(content).not.toMatch(/tools: "[^"]*Write/);
    expect(content).toContain('complete diff');
    expect(content).toContain('.harness.yaml');
    expect(content).toContain('### Assessment');
  });

  it('spec-reviewer is read-only, adversarial, and explicit-dispatch', () => {
    const content = read('agents/spec-reviewer.md');
    expect(content).toContain('<!-- rig-generated -->');
    expect(content).toContain('name: spec-reviewer');
    expect(content).toContain('Do not invoke proactively');
    expect(content).not.toMatch(/tools: "[^"]*Edit/);
    expect(content).not.toMatch(/tools: "[^"]*Write/);
    expect(content).toContain('Do Not Trust the Report');
  });

  it('implementer has full tools, marker, and evidence discipline', () => {
    const content = read('agents/implementer.md');
    expect(content).toContain('<!-- rig-generated -->');
    expect(content).toContain('name: implementer');
    expect(content).toContain('Do not invoke proactively');
    expect(content).not.toMatch(/^tools:/m); // frontmatter omits tools -> inherits all
    expect(content).toContain('show output before reporting');
    expect(content).toContain('BLOCKED');
  });

  it('agents carry backstop-level turn budgets with partial-status guidance', () => {
    const budgets: Record<string, number> = {
      'code-reviewer': 75,
      'spec-reviewer': 50,
      'implementer': 150,
    };
    for (const [agent, turns] of Object.entries(budgets)) {
      const content = read(`agents/${agent}.md`);
      expect(content).toContain(`maxTurns: ${turns}`);
      expect(content).toContain('runaway backstop');
      expect(content).toContain('partial status');
    }
    expect(read('agents/scout.md')).toContain('maxTurns: 30');
  });

  it('agent tool lists use get_symbol_source (jcodemunch consolidated get_symbol/get_symbols away in d040bf1)', () => {
    for (const agent of ['scout', 'code-reviewer', 'spec-reviewer']) {
      const content = read(`agents/${agent}.md`);
      expect(content).toContain('mcp__jcodemunch__get_symbol_source');
      // The exact old pair must be gone; get_symbol_source must not be a
      // substring of either removed name (it isn't), so this is unambiguous.
      expect(content).not.toContain('mcp__jcodemunch__get_symbol,mcp__jcodemunch__get_symbols');
    }
  });
});

describe('skill templates — typed dispatch', () => {
  it('sdd-plus dispatches all three typed agents with fallback', () => {
    const content = read('skills/sdd-plus/SKILL.md');
    expect(content).toContain('Agent(subagent_type="implementer"');
    expect(content).toContain('Agent(subagent_type="spec-reviewer"');
    expect(content).toContain('Agent(subagent_type="code-reviewer"');
    expect(content).toContain('superpowers:subagent-driven-development');
    expect(content).toContain('fall back to a general-purpose');
    expect(content).toContain('signal stack');
  });

  it('review-plus dispatches spec-reviewer and code-reviewer', () => {
    const content = read('skills/review-plus/SKILL.md');
    expect(content).toContain('Agent(subagent_type="spec-reviewer"');
    expect(content).toContain('Agent(subagent_type="code-reviewer"');
    expect(content).toContain('fall back to a general-purpose');
  });

  it('gated-plan carries the parallelism/independence contract', () => {
    const content = read('skills/gated-plan/SKILL.md');
    expect(content).toContain('Depends on: Task');
    expect(content).toContain('exhaustive');
  });

  it('gated-plan emits the Spec: pointer required by superpowers 7.0.0 plans', () => {
    const content = read('skills/gated-plan/SKILL.md');
    expect(content).toContain('`Spec:`');
    // Absent spec must be stated, not omitted, so SDD asks instead of inferring.
    expect(content).toContain('**Spec:** none');
  });

  it('gated-plan emits the Review Focus section and spec-reviewer verifies its pinning tests', () => {
    const plan = read('skills/gated-plan/SKILL.md');
    expect(plan).toContain('Review Focus');
    // Each item is pinned by a test in the owning task, not free-floating prose.
    expect(plan).toContain('pinned');
    const spec = read('agents/spec-reviewer.md');
    expect(spec).toContain('Review Focus');
    expect(spec).toContain('pinning test');
  });

  it('sdd-plus keeps per-task dispatch and declines superpowers batching (offered through 7.0.1)', () => {
    const content = read('skills/sdd-plus/SKILL.md');
    expect(content).toContain('do not batch');
    // The rationale must sit with the serialization rule it overrides.
    expect(content).toContain('load-bearing');
    expect(content).toContain('fresh implementer subagent per task');
  });

  it('sdd-plus answers the superpowers plan handoff (7.0.1 unchanged): Subagent-driven, tdd+ is the native peer', () => {
    const content = read('skills/sdd-plus/SKILL.md');
    expect(content).toContain('Subagent-driven');
    // The choice is made once at the plan level — no drifting mid-plan.
    expect(content).toContain('Native mid-plan');
    // Per-task dispatch survives the handoff (the #2078 decline still stands).
    expect(content).toContain('#2078');
  });

  it('tdd+/sdd+ document the deliberate #2110 divergence (full suite stays in verify+)', () => {
    const tdd = read('skills/tdd-plus/SKILL.md');
    expect(tdd).toContain('Deliberate divergence');
    expect(tdd).toContain('#2110');
    // Prose and hook behavior must agree: the zero-defect block is the gate.
    expect(tdd).toContain('zero-defect');
    const sdd = read('skills/sdd-plus/SKILL.md');
    expect(sdd).toContain('full-suite-during-the-loop');
    // A failure in a test the implementer did not author is named, not hidden.
    expect(sdd).toContain('name that failure');
  });

  it('loop-design overlay survives the superpowers 7.0.1 sizing paths', () => {
    const content = read('skills/loop-design/SKILL.md');
    expect(content).toContain('Sizing scales; this overlay does not');
    // The opt-in question must not be skipped on the small/skip-the-questions paths.
    expect(content).toContain('opt-in question is still asked');
    // Skipping the base skill's questions is not opting out of the loop trajectory.
    // 7.0.1 makes the skill's own skip offer conditional (never on by-name
    // invocation, so never on the /brain+ path) — coverage still applies when
    // the user waves the questions off themselves.
    expect(content).toContain('skip-the-questions path');
    // The opt-in lands inside 7.0.1's owns-the-choices conversation.
    expect(content).toContain('owns-the-choices');
  });

  it('typed agents state the no-nested-subagent rule explicitly', () => {
    for (const agent of ['implementer', 'code-reviewer', 'spec-reviewer']) {
      const content = read(`agents/${agent}.md`);
      expect(content).toContain('No Nested Subagents');
    }
    // implementer has no tools restriction, so the rule is the only guard.
    expect(read('agents/implementer.md')).not.toMatch(/^tools:/m);
    expect(read('agents/implementer.md')).toContain('no `Agent`/`Task` calls');
  });

  it('sdd-plus offers team mode behind detection and config', () => {
    const content = read('skills/sdd-plus/SKILL.md');
    expect(content).toContain('agent-teams');
    expect(content).toContain('team_execution');
    expect(content).toContain('Team mode available');
    expect(content).toContain('at most 3');
    expect(content).toContain('sequential dispatch');
  });
});

// Removed with the slimming: assertions on the generic constitutional / mock-policy
// boilerplate that brain+/plan+ used to carry — hooks enforce those rules now, so
// the skills no longer restate them.
describe('skill templates — loop-design, gated-plan, stubs, sdd+ wrap-up', () => {
  const LD_DO_NOT = 'Do not use for libraries, one-off scripts, interactive UI apps, or ordinary feature work; use superpowers:brainstorming for those.';
  const GP_DO_NOT = 'Do not use for small or single-task changes, or for plans you will execute inline; use superpowers:writing-plans.';
  const SDD_DO_NOT = 'Do not use for tightly coupled or small plans; use superpowers:executing-plans or work inline.';

  it.each([
    ['loop-design', LD_DO_NOT],
    ['gated-plan', GP_DO_NOT],
    ['sdd-plus', SDD_DO_NOT],
  ])('%s description carries its Do-not-use clause verbatim', (skill, clause) => {
    const fm = read(`skills/${skill}/SKILL.md`).split('---')[1];
    expect(fm).toContain(clause);
  });

  it.each(['loop-design', 'gated-plan'])('%s has Use when / Don\'t use when before Procedure', (skill) => {
    const content = read(`skills/${skill}/SKILL.md`);
    const use = content.indexOf('## Use when');
    const dont = content.indexOf("## Don't use when");
    const proc = content.indexOf('## Procedure');
    expect(use).toBeGreaterThan(-1);
    expect(dont).toBeGreaterThan(use);
    expect(proc).toBeGreaterThan(dont);
  });

  it('loop-design hands off to brainstorming and chains to gated-plan; gated-plan chains to sdd+', () => {
    const ld = read('skills/loop-design/SKILL.md');
    expect(ld).toContain('superpowers:brainstorming');
    expect(ld).toContain('/gated-plan');
    const gp = read('skills/gated-plan/SKILL.md');
    expect(gp).toContain('superpowers:writing-plans');
    expect(gp).toContain('/sdd+');
  });

  it('brain-plus and plan-plus are stubs naming their replacements', () => {
    const b = read('skills/brain-plus/SKILL.md');
    const p = read('skills/plan-plus/SKILL.md');
    expect(b).toContain('loop-design');
    expect(p).toContain('gated-plan');
    expect(b).not.toContain('## Procedure');
    expect(p).not.toContain('## Procedure');
  });

  it('sdd-plus names gated-plan and wraps up with the signal stack and full suite, not /verify+', () => {
    const s = read('skills/sdd-plus/SKILL.md');
    expect(s).toContain('gated-plan');
    expect(s).toContain("run every applicable signal-stack\n   layer's signal");
    expect(s).toContain('Run the full test suite');
    expect(s).not.toContain('invoke `/verify+`');
    expect(s).toContain('superpowers:finishing-a-development-branch');
  });

  it('verify-harness checks loop-design/gated-plan, keeps 38 points, S7 is informational', () => {
    const h = read('skills/verify-harness/SKILL.md');
    expect(h).toContain('XX/38');
    expect(h).toContain('/loop-design');
    expect(h).toContain('/gated-plan');
    expect(h).toMatch(/\*\*S7\*\*: Informational \(deprecated\).*never a fail/);
  });
});

describe('skill templates — loop-aware vocabulary', () => {
  it('loop-design elicits the loop trajectory opt-in', () => {
    const content = read('skills/loop-design/SKILL.md');
    expect(content).toContain('references/agent-loops.md');
    expect(content).toContain('Loop-fit assessment');
    expect(content).toContain('opt-in');
    expect(content).toContain('signal stack');
    expect(content).not.toContain('Stack-first design');
  });

  it('gated-plan orders signal-stack-first when design opted in', () => {
    const content = read('skills/gated-plan/SKILL.md');
    expect(content).toContain('references/agent-loops.md');
    expect(content).toContain('signal-stack-first');
    expect(content).toContain('gating signal');
  });

  it('tdd-plus and verify-plus use signal-stack vocabulary', () => {
    const tdd = read('skills/tdd-plus/SKILL.md');
    expect(tdd).toContain('gating signal');
    expect(tdd).toContain('integration-layer');
    const verify = read('skills/verify-plus/SKILL.md');
    expect(verify).toContain('signal stack');
  });

  it('verify-harness covers the typed agents and sdd+', () => {
    const content = read('skills/verify-harness/SKILL.md');
    expect(content).toContain('**SK6**');
    expect(content).toContain('**AG8**');
    expect(content).toContain('Agent(subagent_type="code-reviewer")');
    expect(content).toContain('XX/38');
  });

  it('tdd+ and sdd+ carry the branch-discipline preflight', () => {
    for (const skill of ['tdd-plus', 'sdd-plus']) {
      const content = read(`skills/${skill}/SKILL.md`);
      expect(content).toContain('branch discipline');
      expect(content).toContain('isolated workspace');
    }
  });

  it('review+ prefers a PR when branch discipline is active', () => {
    expect(read('skills/review-plus/SKILL.md')).toContain('gh pr create');
  });
});

describe('skill templates — savings aggregation', () => {
  it('savings aggregates counters across all matching session cache files', () => {
    const content = read('skills/savings/SKILL.md');
    // Gather every cache file for this project, not just one
    expect(content).toContain('ALL files whose `cwd` matches');
    // Sum tool-call counters across the matching files
    expect(content).toContain('Sum `metricCounters`');
    // Baseline and environment come from the most recent file only
    expect(content).toMatch(/`metricsBaseline` and `environment`[\s\S]{0,120}?most recent matching file/);
    // Staleness is anchored to session start: the most recent file's baseline
    // capture timestamp, with 24 hours as the outer bound only
    expect(content).toContain('`metricsBaseline.capturedAt`');
    expect(content).toContain('session-start anchor');
    expect(content).toMatch(/`updatedAt` predates the anchor/);
    expect(content).toContain('older than 24 hours');
  });

  it('savings names the opt-in flag for the session-cache allow entries', () => {
    const content = read('skills/savings/SKILL.md');
    // Allow entries are opt-in: plain `rig init` and `--force` add none
    expect(content).not.toContain('auto-allows');
    expect(content).not.toContain('rig init --force');
    expect(content).toContain('rig init --broad-permissions');
  });
});

describe('hook templates — rtk rewrite auto-allow gate', () => {
  it('pre-tool-use.ts pairs permissionDecision:allow ONLY when the rewrite is autoAllow', () => {
    const content = read('hooks/pre-tool-use.ts');
    // rtk exit 3 (Ask/Default) must NOT be auto-allowed — emit updatedInput
    // without permissionDecision so Claude Code prompts (rtk-ai/rtk#1155).
    expect(content).toContain('autoAllow');
    expect(content).toMatch(/autoAllow\s*\?\s*\{\s*permissionDecision/);
  });
});

describe('verify-harness — typed-agent enforcement check', () => {
  it('includes the AG9 general-purpose→typed steering check', () => {
    const content = read('skills/verify-harness/SKILL.md');
    expect(content).toContain('typed_agent_enforcement');
    expect(content).toContain('general-purpose');
  });

  it('includes the S6 superpowers detection check', () => {
    const content = read('skills/verify-harness/SKILL.md');
    expect(content).toContain('superpowers: installed');
    expect(content).toContain('claude-plugins-official');
  });
});

describe('agent tool lists — Release 2 adoptions (F1 jcodemunch + F2 graphify)', () => {
  it('scout adopts plan_turn/get_ranked_context/assemble_task_context + get_node/get_neighbors', () => {
    const content = read('agents/scout.md');
    for (const t of ['mcp__jcodemunch__plan_turn', 'mcp__jcodemunch__get_ranked_context', 'mcp__jcodemunch__assemble_task_context', 'mcp__graphify__get_node', 'mcp__graphify__get_neighbors']) {
      expect(content, t).toContain(t);
    }
  });

  it('code-reviewer adopts search_ast/winnow_symbols + get_node/get_neighbors', () => {
    const content = read('agents/code-reviewer.md');
    for (const t of ['mcp__jcodemunch__search_ast', 'mcp__jcodemunch__winnow_symbols', 'mcp__graphify__get_node', 'mcp__graphify__get_neighbors']) {
      expect(content, t).toContain(t);
    }
  });

  it('spec-reviewer adopts graphify get_node/get_neighbors', () => {
    const content = read('agents/spec-reviewer.md');
    for (const t of ['mcp__graphify__get_node', 'mcp__graphify__get_neighbors']) {
      expect(content, t).toContain(t);
    }
  });
});

describe('skill templates — deprecation lines (release N)', () => {
  const rows: Array<[string, string, boolean]> = [['tdd-plus','superpowers:test-driven-development',true],
    ['verify-plus','superpowers:verification-before-completion',true],
    ['review-plus','superpowers:requesting-code-review',false],
    ['debug-plus','superpowers:systematic-debugging',false],
    ['investigate','superpowers:systematic-debugging',false]];
  it.each(rows)('%s is deprecated in favor of %s', (dir, replacement, zeroDefaultNote) => {
    const content = read(`skills/${dir}/SKILL.md`);
    const desc = content.match(/^description: "(.*)"$/m)?.[1] ?? '';
    expect(desc.startsWith('Deprecated:')).toBe(true);
    expect(desc).toContain(replacement);
    const body = content.split('<!-- rig-generated -->')[1].trim();
    // The note is a wrapped blockquote after a markdownlint directive comment (MD041).
    const firstLine = body
      .split('\n')
      .filter((l) => !l.startsWith('<!-- markdownlint-'))
      .join('\n')
      .split('\n\n')[0]
      .replace(/\n> ?/g, ' ');
    expect(firstLine.startsWith('> **Deprecated.**')).toBe(true);
    expect(firstLine).toContain(replacement);
    expect(firstLine).toContain("rig's hooks still apply");
    if (zeroDefaultNote) {
      expect(firstLine).toContain('zero-defect stays advisory');
    } else {
      expect(firstLine).not.toContain('zero-defect stays advisory');
    }
  });
});
