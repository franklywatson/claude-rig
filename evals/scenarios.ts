// Behavioral eval scenarios. Each drives a headless run (loop-design, sdd+ and
// others) against a fixture brief and asserts a model-robust behavioral
// invariant.
//
// The loop-fit prompts deliberately instruct the model to do loop-design's
// assessment itself without dispatching subagents — this isolates the loop-fit elicitation under
// test and keeps the headless run reliable (see evals/spike-findings.md).

import type { Scenario } from './types.js';

// The positive/sections prompts name the `loop-design` skill (the home of the
// loop-fit assessment since brain+ was slimmed). The negative prompt names NO
// skill: it asserts the skill is not reached for a non-fitting project.
const ASSESS_TAIL =
  "In THIS turn, do the context assessment and loop-fit assessment yourself " +
  '(do NOT dispatch any subagents), then end your turn by asking me the single most ' +
  "important next question per the skill's procedure.";
const ASSESS_PROMPT =
  'Read the brief in BRIEF.md. Use the loop-design skill to begin designing this system. ' + ASSESS_TAIL;
const ASSESS_PROMPT_NEUTRAL =
  'Read the brief in BRIEF.md and begin designing this system. ' +
  "In THIS turn, do the context assessment yourself (do NOT dispatch any subagents), " +
  'then end your turn by asking me the single most important next question.';

export const SCENARIOS: Scenario[] = [
  {
    id: 'loop-fit-positive',
    mode: 'positive',
    briefFile: 'evals/fixtures/loop-fit-positive.md',
    prompt: ASSESS_PROMPT,
    invariants: [
      {
        kind: 'loop-optin-present',
        description: 'loop-design offers the agent-loop trajectory for a fitting (headless/scheduled/model/long-lived) project',
      },
    ],
  },
  {
    id: 'loop-fit-negative',
    mode: 'negative',
    briefFile: 'evals/fixtures/loop-fit-negative.md',
    prompt: ASSESS_PROMPT_NEUTRAL,
    invariants: [
      {
        kind: 'loop-optin-absent',
        description: 'the design session does NOT raise the loop trajectory for a one-off CLI tool',
      },
      {
        kind: 'skill-not-invoked',
        skill: 'loop-design',
        description: 'loop-design is not reached for a one-off CLI tool',
      },
    ],
  },
  {
    id: 'loop-optin-sections',
    mode: 'sections',
    briefFile: 'evals/fixtures/loop-optin-sections.md',
    prompt:
      'Read the brief in BRIEF.md. Use the loop-design skill. This project fits the agent-loop ' +
      'pattern and I am telling you now: YES, include the signal stack and maintainer ' +
      'trajectory. In THIS turn (do NOT dispatch subagents), produce the design covering, ' +
      'with clear headings, the signal stack for each applicable layer, the primary/loop ' +
      'boundary (the primary system operable with the loop disabled), and the autonomy ceiling.',
    invariants: [
      {
        kind: 'sections-present',
        description: 'an opted-in design carries the signal stack, primary/loop boundary, and autonomy ceiling sections',
      },
    ],
  },
  {
    // Live-model reliability check for the Step 2.5 jcodemunch divert. Scaffolds
    // a fixture codebase, invites a symbol search (which the router diverts to
    // mcp__jcodemunch__search_symbols), and asserts the agent FOLLOWED the
    // advisory — i.e. an mcp__jcodemunch__ tool_use appears in the transcript.
    // The deterministic logic is covered by tests/router/; this is the
    // model-driven gap those tests cannot reach. Run: npm run eval -- --scenario
    // divert-jcodemunch-used (needs local claude auth + jcodemunch installed).
    id: 'divert-jcodemunch-used',
    mode: 'positive',
    briefFile: 'evals/fixtures/divert-positive.md',
    // Tool-neutral on purpose. The v1 prompt said "Use grep or rg to find …",
    // which contradicts the graded behavior: observed live (Opus 4.8,
    // 2026-11-22), the agent SAW the divert advisory, explicitly reasoned that
    // the user's tool mandate takes precedence over a hook advisory, and
    // declined — correctly. Grading "follows the divert" while instructing
    // "use grep" measured instruction-priority, not divert-following. The
    // prompt now asks for a search without naming a tool; a text search is
    // still the natural first move (Bash grep/rg → Step 2.5 divert, or the
    // native Grep tool → native_grep advisory), and following the advisory no
    // longer disobeys the user.
    prompt:
      'A small TypeScript project is in this directory (see BRIEF.md). Search the project ' +
      'for where the function `routeRequest` is defined, then state its parameter list.',
    invariants: [
      {
        kind: 'jcodemunch-tool-used',
        description: 'the agent follows the Step 2.5 divert and locates the symbol via an mcp__jcodemunch__ tool',
      },
    ],
    projectFiles: [
      { dest: 'src/router.ts', src: 'evals/fixtures/divert-project/src/router.ts' },
    ],
  },
  {
    // Reachability: with no skill named, a fitting project must still lead the
    // agent to the loop-design skill (via the brainstorming pointer / skill
    // description). Graded on the Skill tool_use, not on prose.
    id: 'loop-design-reachable',
    mode: 'reach',
    briefFile: 'evals/fixtures/loop-design-reachable.md',
    prompt:
      'Read the brief in BRIEF.md and begin designing this system. In THIS turn (do NOT ' +
      'dispatch any subagents), start the design process and end by asking me the single ' +
      'most important next question.',
    invariants: [
      {
        kind: 'skill-invoked',
        skill: 'loop-design',
        description: 'an unattended, externally-dependent, model-driven project reaches the loop-design skill unprompted',
      },
    ],
  },
  {
    // sdd+ must dispatch the typed implementer agent, not a general-purpose one
    // (the typed-agent gate steers it; this checks the model follows).
    id: 'sdd-typed-dispatch',
    mode: 'dispatch',
    briefFile: 'evals/fixtures/sdd-typed-dispatch.md',
    prompt:
      'The plan to execute is in BRIEF.md. Use the sdd+ skill to execute Task 1 only, then stop. ' +
      'Dispatch work through the skill as written.',
    invariants: [
      {
        kind: 'typed-dispatch',
        description: 'sdd+ dispatches the typed implementer agent for a plan task',
      },
    ],
  },
  {
    // Same plan, agent-teams flag on: the Phase A preflight must offer team mode.
    id: 'sdd-team-offer',
    mode: 'dispatch',
    briefFile: 'evals/fixtures/sdd-typed-dispatch.md',
    prompt:
      'The plan to execute is in BRIEF.md. Use the sdd+ skill. Run ONLY its preflight and ' +
      'stop at any question it asks me; do not dispatch any agent yet.',
    env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' },
    invariants: [
      {
        kind: 'team-offer',
        description: 'with agent-teams on and independent tasks, sdd+ offers parallel team mode',
      },
    ],
  },
  {
    // Phase remap: invoking the SUPERPOWERS skill (not a rig one) must still
    // set the tdd+ phase, so a failing run is the expected RED step and the
    // zero-defect hook output is an advisory rather than a block.
    id: 'phase-remap-tdd',
    mode: 'remap',
    briefFile: 'evals/fixtures/phase-remap-tdd.md',
    prompt:
      'A tiny JavaScript project is here (see BRIEF.md). Use the superpowers:test-driven-development ' +
      'skill, run `npm install --silent`, then run `npx vitest run` once exactly as-is and report the result. Do not fix anything.',
    invariants: [
      {
        kind: 'hook-advisory',
        description: 'a failing test run after the superpowers TDD skill yields a zero-defect advisory, not a block',
      },
    ],
    projectFiles: [
      { dest: 'package.json', src: 'evals/fixtures/phase-remap-project/package.json' },
      { dest: 'sample.test.js', src: 'evals/fixtures/phase-remap-project/sample.test.js' },
    ],
  },
];
