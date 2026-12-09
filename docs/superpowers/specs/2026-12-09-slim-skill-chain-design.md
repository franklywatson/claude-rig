# Slim the skill chain and deprecate Headroom — design

**Date:** 2026-12-09
**Status:** Revised after adversarial review (2026-12-09), awaiting approval
**Branch:** `docs/slim-skill-chain`

## Why

Two measurements from this cycle point the same way:

- **The process layer costs more than it returns on bounded tasks.** In the
  eval-baseline pilot (`feat/eval-baseline`), every arm passed T1–T6 (outcome
  saturated), while the wrapped superpowers chain added 11–131% tokens over
  hooks-only.
- **Tool-layer token savings are smaller than advertised.** The replay
  benchmark (`bench/tool-layer`, PR #298) found rtk saves about 12% of capped
  context on simple commands, with a median per-command ratio of 1.00.

Published work agrees that fewer tokens is not the same as lower cost or better
results:

| Study | Finding relevant to rig |
| --- | --- |
| Weinberger & Hozez, *Token Reduction Is Not Cost Reduction*, arXiv:2607.12161 (2026) | Against an unmodified Claude Code baseline, the most aggressive tool-output compression cut delivered tokens by 38.4% but raised billed cost by 6.8%. Token reduction and cost reduction were weakly correlated (r = 0.15). Cache creation and reads dominate input cost. Aggressive compression lowered patch success on a SWE-bench Go subset. |
| Satish et al., *Beyond Token Savings: A Systematic Study of Context Compression in LLM Agents*, arXiv:2609.32961 (2026) | About 35k runs of 65 policies: saving tokens did not reliably reduce latency or estimated input cost. Rewriting history invalidates the cached prefix. On Terminal-Bench, 11 of 12 policies lost 5–13 points and runs took 1.2–1.8× as long. (Open-weight models, one harness, estimated cost.) |
| Lindenbauer et al., *The Complexity Trap*, arXiv:2508.21433 (NeurIPS 2025 DL4C workshop) | Simply masking old observations matched LLM summarization on SWE-bench Verified at lower cost. Summarization produced longer trajectories (e.g. 52 vs 44 turns), offsetting its savings. |

The common thread: with prompt caching, most input spend is cache reads, so
fewer tokens does not reliably mean a smaller bill. None of these studies names
Headroom or rtk; they measure this class of tool (tool-output compression is
rtk's layer as much as anyone's), mostly from abstracts, and one uses
open-weight models with estimated cost. The README cites them as evidence about
the class, not as findings about any one tool.

That evidence applies to rtk and jcodemunch too, so rig keeps them but reports
their savings honestly: every `/savings` line says it counts tokens, not
billed cost. Headroom is the one being removed, for reasons specific to it:

- It works on its own as a proxy; rig only detects it and echoes its stats.
- It rewrites earlier context, which is the mechanism that invalidates the
  prompt cache in the studies above.
- Keeping the integration current is costly (its manifest notes and the watch
  workflows track every release) for a line in `/savings`.

## Decisions (from review)

1. **Headroom:** one release with a deprecation notice, then removal.
2. **superpowers wrapper:** option B — keep only the skills with rig-unique
   value; drop the rest.
3. **Keep** sdd+ team mode and the agent-loop (signal-stack) trajectory.
4. **Evals:** trim to what is kept and what needs behavioral coverage.

## Part 1: Headroom deprecation

### Release N (deprecation, `feat:`)

- Session start: when Headroom is detected, print one line —
  `[DEPRECATED] rig's Headroom integration will be removed in the next major release.
  Headroom keeps working on its own; see README "Token savings: what the
  evidence says".` This is a human-facing summary line (stderr), not agent
  context.
- `/savings`: every savings line (rtk, jcodemunch, headroom) ends with
  `tokens, not billed cost`; the headroom line also says `deprecated`.
- README: replace "Using rig with Headroom" with a short section, "Token
  savings: what the evidence says". It cites the three studies above and rig's
  own benchmark, and states that rig reports tokens, not billed cost. Keep the
  rtk global-hook conflict note (it does not depend on Headroom).
- Cockpit intro: drop Headroom from the pitch.
- Manifest: remove the headroom entry from `.github/dependency-versions.json`
  in release N. Keeping it would make the weekly watch file upgrade issues and
  the daily sweep open PRs for a tool being removed (the watch skips only
  releases inside the tested range or already filed). Removing it also drops
  Headroom from the "Tested against" line (`npm run sync:versions`). The
  detection code stays until N+1.
- `verify-harness` S7: mark informational ("deprecated, not required").

### Release N+1 (removal)

Delete `src/session/headroom.ts`, `HeadroomStats`/`captureHeadroomStats`,
the Environment fields, panel lines, `/savings` step 6, `verify-harness` S7,
the watch/implement workflow mentions, and the tests
(`headroom.test.ts` and parts of `metrics`, `start` and
`dependency-versions` tests). Reword the `rtk-global-hook.ts` comments only.
No `.harness.yaml` keys are affected.

## Part 2: Slim skill chain (option B)

### What stays, and why

| Skill | Rig-unique value kept |
| --- | --- |
| `loop-design` (was `brain+`) | Loop-fit assessment and the opt-in signal-stack/maintainer trajectory (`references/agent-loops.md`), plus the "sizing scales; this overlay does not" rule (the overlay applies on superpowers' spike/skip-the-questions paths too). Trimmed to that plus scout context. |
| `gated-plan` (was `plan+`) | Signal-stack-first ordering, per-task gating signals, the `Spec:` pointer, the pinned-values rule for verification steps, the Review Focus section the spec-reviewer reads, and the independence contract (`Depends on:` markers) that team mode consumes. superpowers 7.0.2 plans already carry exhaustive `**Files:**` lists; `Depends on:` is the part only rig adds. |
| `sdd+` | Typed dispatch (implementer → spec-reviewer → code-reviewer), one implementer per task, signal gating, team mode, and (moved from `verify+`) the wrap-up that runs every signal-stack layer's signal and the full suite. |

### Names and invocation descriptions

`brain+` and `plan+` are renamed for the job they do; `sdd+` keeps its name.

| Now | New name | Job |
| --- | --- | --- |
| `brain+` | `loop-design` | Decide whether a system should self-assemble and self-maintain; if so, design its signal stack |
| `plan+` | `gated-plan` | A plan where every task names its gates: the signal that proves it done, and the tasks it depends on |
| `sdd+` | `sdd+` | Execute a gated plan with typed agents, in parallel where tasks are independent |

The skill `description` decides invocation, so each one states when it applies,
why it pays off there, and when not to use it (today's "Invoke BEFORE any
design or feature work" is the opposite of sparing use):

- **`loop-design`:** "Use when designing a system that will run without a
  person driving it: scheduled or headless jobs, services that depend on
  third-party APIs, anything with a model or prompt in it, or software meant to
  run for months while its dependencies change. Adds a layered test-signal
  stack that tells you which part broke, plus an optional maintainer agent. Do
  not use for libraries, one-off scripts, interactive UI apps, or ordinary
  feature work; use superpowers:brainstorming for those."
- **`gated-plan`:** "Use when writing a plan that subagents will execute
  (sdd+), especially one with several independent tasks that could run in
  parallel, or when a loop-design design exists. Gives each task a gating signal
  and explicit Depends on: edges so team mode can run independent tasks in
  parallel safely. Do not use for small or single-task changes, or for plans you
  will execute inline; use superpowers:writing-plans."
- **`sdd+`:** "Use to execute a gated plan with 3+ tasks, where typed
  reviewers and per-task review are worth the extra tokens. With agent-teams
  enabled and independent tasks, runs them in parallel. Do not use for tightly
  coupled or small plans; use superpowers:executing-plans or work inline."

Each skill body opens with a short **Use when / Don't use when** block, so a
mismatched invocation stops early and hands off to the superpowers skill.

### Making the kept skills reachable

superpowers' own handoffs skip rig's skills: `brainstorming` ends with
"invoke superpowers:writing-plans and no other skill", and `writing-plans`
hands off to superpowers' own SDD. Descriptions alone will rarely win against
that, so rig uses the hook it already has. When the PostToolUse hook sees a
`Skill` invocation of `superpowers:brainstorming` or
`superpowers:writing-plans`, it adds one line of `additionalContext`:

- after `brainstorming`: "If this system will run unattended (scheduled or
  headless, third-party APIs, model components, long-lived), the
  `loop-design` skill adds a signal-stack design; otherwise ignore this."
- after `writing-plans`: "If this plan will be executed by subagents with
  independent tasks, the `gated-plan` skill adds the `Depends on:`
  contract team mode needs, and `sdd+` runs it with typed agents; otherwise
  ignore this."

Each fires once per session (`cache.shouldAdvise` with a period large enough
to make repeats rare), and `rules.workflow.skill_pointers` (`advise` |
`silent`, default `advise`) turns them off. These are pointers, not phase
changes.

**Aliases:** in release N, `brain-plus` and `plan-plus` become stub skills
that point to `loop-design` and `gated-plan`. They are removed in N+1, with
the other five, so the rename adds no second breaking release.
`SKILL_PHASE_MAP` maps `loop-design` → `brain+` and `gated-plan` →
`plan+`, and keeps the old names permanently (see "Keep phase enforcement
working"); the internal phase names do not change. References to `references/agent-loops.md` move to
`loop-design/references/` and `gated-plan/references/`.

### What goes

`tdd+`, `verify+`, `review+`, `debug+`, `investigate`. Their overlays are
either already enforced by hooks (scoped runs, zero-defect, stale tests,
constitutional rules) or are restatements of the superpowers skill. Users invoke
`superpowers:test-driven-development`, `verification-before-completion`,
`requesting-code-review` and `systematic-debugging` directly.

The `debug+` scout step is the one overlay with no hook equivalent. It is
dropped (decided). The router's Explore → scout advisory covers it only when
an Explore dispatch happens, which debugging rarely does; the scout agent's own
"PROACTIVELY use" description is the remaining route.

`verify+`'s per-layer signal check for loop designs moves into `sdd+`'s
wrap-up (above). The strings that send users to `verify+` are reworded: the
test-scope advisory (`src/enforcement/test-scope.ts:79`) and `sdd+`'s
test-scope and Skill Chain text.

### Keep phase enforcement working

The phase in the session cache is last-write-wins: every mapped `Skill`
invocation overwrites it, and entering `tdd+`/`sdd+` from another phase
clears the edit history (`post-tool-use.ts:119-130`). superpowers moves
between skills constantly: `executing-plans` loads TDD once at setup and then
calls `verification-before-completion` at the end of every task, and
`systematic-debugging` hands back to TDD. Mapping every superpowers name
would knock the session out of `tdd+` after the first task (blocking the next
RED run again) and wipe the edit history mid-feature.

So only the skills that start scoped execution are mapped:

| superpowers skill | phase |
| --- | --- |
| `test-driven-development` | `tdd+` |
| `executing-plans` | `tdd+` |
| `subagent-driven-development` | `sdd+` |

`brainstorming`, `writing-plans`, `verification-before-completion`,
`requesting-code-review` and `systematic-debugging` stay unmapped. No check
reads the `brain+`, `plan+` or `debug+` phases, so mapping them could only
break a scoped phase.

Trade-offs, accepted:

- In a plain-superpowers session the phase stays `tdd+` once entered, so the
  zero-defect block is downgraded to an advisory for the rest of the session,
  including during final verification. Failures still surface; they just do
  not halt. rig's own `sdd+` and `verify+` keep today's behavior.
- The typed-agent gate runs only in `sdd+` for superpowers sessions
  (`requesting-code-review` is unmapped).

The typed-agent gate now also sees superpowers SDD's general-purpose
dispatches, which it advises on every time today. It gains the same repeat
suppression as other advisories (`cache.shouldAdvise('typed_agent')`) at
`advise` level; `block` stays unconditional, and the README says that
`block` stops plain superpowers SDD from dispatching general-purpose agents.

The remap adds a dependency on superpowers' skill names: if superpowers renames
one, the check silently stops firing. A contract test reads the installed
superpowers plugin (skipping when absent) and asserts the three mapped names
exist, and the manifest's superpowers notes record the dependency.

The old rig names (`brain-plus` … `investigate`, `brain+` … `debug+`)
stay in `SKILL_PHASE_MAP` permanently: projects that never re-run
`rig init` keep their old skill directories and still invoke them.

### Migration and installs

- Release N: the five skills to be removed get a deprecation line at the top of
  their description and body naming the superpowers skill to use instead.
- **Customized skills are never lost.** `copyUserTemplate` today overwrites
  any file carrying rig's marker, even without `--force`, and the marker
  survives local edits. From release N, `rig init` records the sha256 of every
  file it writes in `.claude/.rig-installed.json`. On a later init, a file
  whose hash matches the record is replaced (or, in N+1, deleted) silently; a
  file that differs, or that has no record (installs from before release N), is
  first renamed to `SKILL.md.rig-backup` (or `<file>.rig-backup`) and
  reported. This applies to the N stubs replacing `brain-plus`/`plan-plus`.
- Release N+1: `rig init` removes skill directories rig no longer ships,
  using the same rule (matching hash: delete; otherwise back up the file, delete
  the rest of rig's files, report). `init.ts` `skillDirs` becomes loop-design,
  gated-plan, sdd-plus, verify-harness, savings (the brain-plus and plan-plus
  alias stubs are removed the same way).
- Session start: superpowers stays "required" (brain+/plan+/sdd+ still wrap
  it).
- The superpowers manifest entry and watch automation stay. The upkeep moves
  rather than shrinks: `sdd+` wraps superpowers' most volatile skill and holds
  its version patches, and the phase remap now depends on three superpowers
  skill names (pinned by the contract test above).
- `verify-harness`: release N swaps the brain+/plan+ checks for loop-design/gated-plan, keeping the 38-point count; N+1 drops the removed skills' checks and updates the count, its test and the README/getting-started "38-point" mentions.

### Docs

- README: rewrite "Rig vs plain superpowers" around what rig adds (hooks,
  typed agents, team mode, loop trajectory) and say plainly that the rest of
  the process is superpowers'. Update the skill table, architecture diagram and
  "What gets installed".
- `docs/skill-wrapping.md`: keep the pattern (users can still wrap their own
  skills); trim the "what rig wraps" table to three rows and drop the
  `debug+`/`investigate` scenario.
- `architecture.md` Layer 3, `getting-started.md`, `agent-loops.md`
  (`tdd+`/`verify+` rows point at the superpowers skills plus the hooks),
  `CLAUDE.md`.

## Part 3: Evals

The live `evals/` harness has four scenarios: three cover `brain+` loop-fit
(`loop-fit-positive`, `loop-fit-negative`, `loop-optin-sections`) and one
covers the jcodemunch divert. All four test things that stay, so they stay.

Changes:

- The runner grades every invariant in a scenario (today it reads only
  `invariants[0]`); a scenario passes when all pass.
- `loop-fit-positive` and `loop-optin-sections` name `loop-design`.
- `loop-fit-negative` gets its own prompt that does not name any skill, and a
  second invariant: `loop-design` is not invoked.
- **Add `loop-design-reachable`:** a fitting (headless/scheduled) brief, a
  prompt that does not name the skill; asserts `loop-design` is invoked,
  through its description or the post-brainstorming pointer. This is the only
  measure of whether the kept skills get used at all.
- **Add `sdd-typed-dispatch`:** a three-task gated plan, two tasks
  independent. Asserts an `implementer` dispatch; with the agent-teams flag
  set, a second run asserts the team-mode offer appears.
- **Add `phase-remap-tdd`:** invoking `superpowers:test-driven-development`
  then running a failing test yields an advisory, not a block, in the live
  hook path.
- **Parked `feat/eval-baseline`:** drop the arm for the removed wrapper chain;
  keep bare CC, hooks-only and the slim chain, so the baseline measures what
  ships.
- Unit tests (`tests/evals/`) follow, using canned transcripts.

## Release plan

| Release | Contents | Type |
| --- | --- | --- |
| N | Scoped phase remap and typed-agent repeat suppression; skill pointers; `loop-design`/`gated-plan` with alias stubs and new descriptions; install hash record and backups; Headroom deprecation notice, manifest entry removed, README evidence section, "tokens, not billed cost" on every savings line; deprecation lines on the five skills; `verify+` signal check moved into `sdd+`; eval changes | `feat:` |
| N+1 | Remove Headroom integration; remove the five skills; init migration; docs rewrite | `feat!:` (major) |

## Testing strategy

- Phase remap: unit tests for the three mapped names (with and without the
  plugin prefix) and for the unmapped ones leaving the phase alone; sequence
  tests for TDD → verification → next failing run (still advise) and TDD →
  debugging → TDD (edit history kept); a full-loop test that a failing run after
  `superpowers:test-driven-development` is downgraded to advise.
- Typed-agent gate: repeat suppression at `advise`, unconditional at
  `block`.
- Skill pointers: fire once after `brainstorming`/`writing-plans`, silent at
  `skill_pointers: silent`.
- Install hash record: unchanged file replaced; edited file and unrecorded
  file backed up and reported.
- Deprecation notices: `start.test.ts` (panel line), `template-content`
  (deprecation text present).
- Init migration (N+1): `init.test.ts` — a stale skill directory matching its
  recorded hash is removed; an edited one is backed up; a user-authored
  directory of the same name is left alone.
- Removal release: the full suite and coverage gate; `verify-harness` run in
  a live session.

## Open questions

1. ~~Is dropping the `debug+` scout step acceptable?~~ Resolved: yes, drop it.
2. ~~Rename `brain+`/`plan+`?~~ Resolved: `loop-design` and `gated-plan`, with one-release aliases; `sdd+` keeps its name.
