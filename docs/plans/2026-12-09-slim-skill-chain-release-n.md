# Slim skill chain — release N implementation plan

**Spec:** docs/superpowers/specs/2026-12-09-slim-skill-chain-design.md — release N of the design as revised after adversarial review (2026-12-09): scoped phase remap, skill pointers, `loop-design`/`gated-plan` with alias stubs, install hash record, Headroom deprecation, deprecation lines on the five skills, eval changes. Release N+1 (removals) is planned separately after N ships.

**Goal:** Ship every non-breaking part of the design as one `feat:` release, so release N+1 is pure deletion.

**Architecture:** Phase remap and pointers are data and one branch in the PostToolUse handler; the typed-agent gate reuses `cache.shouldAdvise`; `rig init` gains an install record (`.claude/.rig-installed.json`) that decides replace vs back up; renamed skills are new templates with the old directories reduced to redirect stubs; Headroom gets a deprecation line and loses its manifest entry; evals grade every invariant and gain three scenarios.

**Tech stack:** TypeScript, vitest, markdown skill templates.

## Constitutional Rules for This Plan

Active rules (defaults; `.harness.yaml` may override):

- Use real dependencies in stack/E2E tests; mocks are fine in unit tests. Environment detection uses the injectable `ExecFn`, never mocks.
- Show command output before claiming a task done (`evidence_only: block`).
- Every source change carries a matching test change.
- Full-loop assertions: check the primary effect and what reads it next (the phase a Skill invocation sets is what zero-defect, test-scope and the typed-agent gate read).

## Mock Policy

- Stack/E2E (real deps): `rig init` into a temp directory (real filesystem); hook handlers with a real `SessionCache` file in a temp dir.
- Unit tests (mocks ok): `ExecFn` fakes for `headroom`/`rtk` probes; canned transcripts for eval graders.
- No live model in `npm test`. Live `npm run eval` runs are operator-gated and not part of any task's gate.

## Task graph

| Task | Depends on | Parallel with |
| --- | --- | --- |
| 1. Scoped phase remap + typed-agent repeat suppression + superpowers contract test | — | 3, 6 |
| 2. Skill pointers after brainstorming / writing-plans | 1 | 3, 4, 6 |
| 3. Install hash record and backups | — | 1, 2, 6 |
| 4. `loop-design` / `gated-plan`, alias stubs, `sdd+` wrap-up | 3 | 2, 6 |
| 5. Deprecation lines on five skills | 4 | 6, 7 |
| 6. Headroom deprecation, savings honesty, manifest | — | 1–5, 7 |
| 7. Evals | 4 | 5, 6 |
| 8. Docs and README evidence section | 1–7 | — |

---

### Task 1: Scoped phase remap, typed-agent repeat suppression, contract test

**Files:**
- Modify: `src/enforcement/post-tool-use.ts` (`SKILL_PHASE_MAP` and its doc comment), `src/router/typed-agent.ts` (`checkTypedAgentDispatch`)
- Create: `tests/integration/superpowers-contract.test.ts`
- Test: `tests/enforcement/post-tool-use.test.ts`, `tests/router/typed-agent.test.ts`

**Test strategy:** `npx vitest run tests/enforcement/post-tool-use.test.ts tests/router/typed-agent.test.ts tests/integration/superpowers-contract.test.ts`
**Mock check:** none — real temp-dir `SessionCache`; the contract test reads the real plugin directory and skips when absent.
**Gating evidence:** the scoped run's summary line, green, listing the new cases; the contract test's pass (or skip reason) shown.

- [x] **Step 1: Write failing tests.**
  - Mapping (`it.each`, via `handlePostToolUse` with `tool_name: 'Skill'`): `superpowers:test-driven-development`, `test-driven-development` and `superpowers:executing-plans` → `tdd+`; `superpowers:subagent-driven-development` → `sdd+`; `loop-design` → `brain+`; `gated-plan` → `plan+`.
  - Unmapped leave the phase alone (`it.each`, starting from phase `tdd+`): `superpowers:brainstorming`, `superpowers:writing-plans`, `superpowers:verification-before-completion`, `superpowers:requesting-code-review`, `superpowers:systematic-debugging` → phase still `tdd+`.
  - Sequence: TDD → verification → failing vitest run → zero-defect level is `advise`.
  - Sequence: TDD → Edit `src/a.ts` → debugging → TDD → edited files still contain `src/a.ts`.
  - Full loop: `superpowers:test-driven-development` then a failing vitest run → `advise`, not `block`.
  - Existing old names (`tdd-plus`, `brain+` …) still map (regression).
  - `typed-agent.test.ts`: during `sdd+` at `advise`, two general-purpose dispatches → first advises, second returns `null`; at `block`, both block.
  - `superpowers-contract.test.ts`: find `~/.claude/plugins/cache/*/superpowers/*/skills` (latest version); skip with a reason if absent; assert `test-driven-development`, `executing-plans` and `subagent-driven-development` directories exist and their `SKILL.md` frontmatter `name` matches.
- [x] **Step 2: Verify they fail.**
- [x] **Step 3: Implement.** Add the three superpowers names and `loop-design`/`gated-plan` to `SKILL_PHASE_MAP`; keep every existing entry (permanent). Rewrite the doc comment: why only scoped-execution skills are mapped (last-write-wins; superpowers hands off between skills). In `checkTypedAgentDispatch`, at `advise` return `null` unless `cache.shouldAdvise('typed_agent')`; `block` unchanged.
- [x] **Step 4: Verify they pass**, plus `npx vitest run tests/skills/phase-tracker.test.ts` (unchanged, green).
- [x] **Step 5: Commit** — `feat(enforcement): map superpowers' scoped-execution skills to chain phases`.

### Task 2: Skill pointers after brainstorming and writing-plans

**Depends on:** Task 1 (shares `src/enforcement/post-tool-use.ts` and its test)

**Files:**
- Modify: `src/enforcement/post-tool-use.ts`, `src/types.ts` (`WorkflowRules.skill_pointers`), `src/config.ts` (default in `DEFAULT_CONFIG`, which `WORKFLOW_DEFAULTS` derives from, and merge)
- Test: `tests/enforcement/post-tool-use.test.ts`, `tests/config.test.ts`

**Test strategy:** `npx vitest run tests/enforcement/post-tool-use.test.ts tests/config.test.ts`
**Mock check:** none.
**Gating evidence:** scoped run green; one test's emitted `additionalContext` quoted.

- [x] **Step 1: Write failing tests.** A `Skill` invocation of `superpowers:brainstorming` returns an `advise` violation whose message is the spec's `loop-design` pointer text; `superpowers:writing-plans` returns the `gated-plan`/`sdd+` pointer; the second invocation of the same skill in a session returns nothing; `rules.workflow.skill_pointers: silent` returns nothing; config default is `advise` and a `.harness.yaml` value survives `mergeConfigs`. The phase is unchanged by either invocation.
- [x] **Step 2: Verify they fail.**
- [x] **Step 3: Implement.** In the `Skill` branch, after phase handling, look up a pointer by bare skill name; emit it as an `advise` violation when `skill_pointers` is not `silent` and `cache.shouldAdvise('pointer:<name>', 1000)`. Add the config key to the type, defaults and merge.
- [x] **Step 4: Verify they pass.**
- [x] **Step 5: Commit** — `feat(enforcement): point superpowers planning skills at loop-design and gated-plan`.

### Task 3: Install hash record and backups

**Files:**
- Modify: `src/cli/init.ts` (`copyUserTemplate`, `copyGeneratedTemplate` callers, new record read/write)
- Test: `tests/cli/init.test.ts`

**Test strategy:** `npx vitest run tests/cli/init.test.ts`
**Mock check:** none — real temp directories.
**Gating evidence:** scoped run green; a test's printed init report showing one replaced and one backed-up file.

- [x] **Step 1: Write failing tests.**
  - Fresh init writes `.claude/.rig-installed.json` mapping each written skill/agent/reference path to its sha256.
  - Re-init with an unchanged file: replaced, no backup.
  - Re-init after editing a rig-marked skill: original content moved to `SKILL.md.rig-backup`, new template written, path listed in the report.
  - Re-init with a rig-marked file but no record (pre-N install): backed up and reported.
  - A file without the marker: left untouched (today's behavior).
  - `--force` keeps its meaning (overwrite) but still backs up edited files.
- [x] **Step 2: Verify they fail.**
- [x] **Step 3: Implement.** A small record module inside `init.ts` (`readInstallRecord`, `writeInstallRecord`, `sha256`); `copyUserTemplate` decides replace vs back-up-then-replace by comparing the current file's hash to the record; init prints backed-up paths. Export a `removeShippedFile(path, record)` helper with the same rule for N+1 (tested here, unused until N+1).
- [x] **Step 4: Verify they pass.**
- [x] **Step 5: Commit** — `feat(init): record installed files and back up edited ones before replacing`.

### Task 4: `loop-design` and `gated-plan`, alias stubs, `sdd+` wrap-up

**Depends on:** Task 3 (shares `src/cli/init.ts` and `tests/cli/init.test.ts`)

**Files:**
- Create: `templates/skills/loop-design/SKILL.md`, `templates/skills/gated-plan/SKILL.md`
- Modify: `templates/skills/brain-plus/SKILL.md`, `templates/skills/plan-plus/SKILL.md` (stubs), `templates/skills/sdd-plus/SKILL.md`, `templates/skills/verify-harness/SKILL.md`, `templates/references/agent-loops.md`, `src/cli/init.ts` (`skillDirs`, `referenceInstalls`), `src/enforcement/test-scope.ts` (line 79 string)
- Test: `tests/cli/init.test.ts`, `tests/cli/template-content.test.ts`, `tests/skills/skill-definitions.test.ts`, `tests/enforcement/test-scope.test.ts`

**Test strategy:** `npx vitest run tests/cli tests/skills/skill-definitions.test.ts tests/enforcement/test-scope.test.ts`
**Mock check:** none.
**Gating evidence:** scoped run green; a listing of a temp project's `.claude/skills/` showing both new directories with `references/agent-loops.md`.

- [x] **Step 1: Write failing tests.**
  - `init.test.ts`: `loop-design` and `gated-plan` installed with `references/agent-loops.md`; `brain-plus`/`plan-plus` installed as stubs; an edited pre-existing `brain-plus/SKILL.md` is backed up (Task 3 rule) before the stub lands.
  - `template-content.test.ts` — move each `brain-plus`/`plan-plus` assertion to the new skill, deciding per assertion:
    - to `loop-design`: loop-fit fit guidance and opt-in question, signal-stack sections, `Sizing scales; this overlay does not`, `skip-the-questions path`, `owns-the-choices`.
    - to `gated-plan`: signal-stack-first ordering, gating signal, `Spec:` pointer, independence contract, `Review Focus`, `pinned`, the spec-reviewer coupling.
    - deleted with reason (state it in the test file comment): any assertion on the generic constitutional/mock-policy boilerplate that hooks now enforce.
    - new: each new skill's description contains its "Do not use" clause verbatim from the spec; each body has `## Use when` and `## Don't use when` before `## Procedure`; the stubs name their own new skill (`brain-plus` → `loop-design`, `plan-plus` → `gated-plan`) and have no `## Procedure`; `sdd-plus` has the new description, names `gated-plan`, its wrap-up runs every signal-stack layer's signal and the full suite, and no longer sends users to `/verify+`; verify-harness still shows `XX/38` and checks `loop-design`/`gated-plan`, and S7 reads as informational.
  - `skill-definitions.test.ts`: add `loop-design` and `gated-plan` to `EXPECTED_SKILLS` with the full structural checks; add `STUB_SKILLS = ['brain-plus', 'plan-plus']` that require only frontmatter (`name`, deprecated description), the marker, and the redirect line. Check the positive-framing test against the "Don't use when" bullets; if it counts them, exempt that section explicitly.
  - `test-scope.test.ts`: the redirect message no longer says `reserved for the verify+ phase`; it says full-suite runs belong at the end of the task or plan.
- [x] **Step 2: Verify they fail.**
- [x] **Step 3: Implement.**
  - `loop-design/SKILL.md`: `name: loop-design`, the spec's description verbatim; Use when / Don't use when (hands off to `superpowers:brainstorming`); today's `brain+` content trimmed to scout context, loop-fit assessment, opt-in question, signal-stack walk-through, the sizing rule and the loop items of the checklist; keep `argument-hint`, `## Completion`, `## Skill Chain` (next: `/gated-plan`).
  - `gated-plan/SKILL.md`: `name: gated-plan`, description verbatim; Use when / Don't use when (hands off to `superpowers:writing-plans`); `Spec:` pointer, pinned values, Review Focus, signal-stack-first ordering, gating signal per task, independence contract; Skill Chain next: `/sdd+`.
  - Stubs: frontmatter `name` unchanged (`brain+`/`plan+`), description `"Deprecated alias: renamed to loop-design; removed in the next major release."` (`gated-plan` for `plan+`), marker, one paragraph redirect.
  - `sdd-plus`: new description; `plan+` → `gated-plan`; Phase C gains "run every applicable signal-stack layer's signal and report each, then the full suite"; reword lines 112–121 and 155 so the full suite runs at wrap-up, and point onward to `superpowers:requesting-code-review` / `superpowers:finishing-a-development-branch`.
  - `verify-harness`: swap the brain+/plan+ presence checks for loop-design/gated-plan (count stays 38); S7 "Informational (deprecated): …; never a fail".
  - `init.ts`: add both skills to `skillDirs`; install `agent-loops.md` into `loop-design` and `gated-plan` (drop the brain-plus/plan-plus reference installs; existing copies there are left in place).
  - `agent-loops.md`: `brain+`/`plan+` → `loop-design`/`gated-plan`; the `verify+` row points at `sdd+`'s wrap-up.
  - `test-scope.ts`: reword the line-79 string.
- [x] **Step 4: Verify they pass.**
- [x] **Step 5: Commit** — `feat(skills): add loop-design and gated-plan; alias brain+ and plan+`.

### Task 5: Deprecation lines on the five skills to be removed

**Depends on:** Task 4 (shares `tests/cli/template-content.test.ts`, `tests/skills/skill-definitions.test.ts`)

**Files:**
- Modify: `templates/skills/tdd-plus/SKILL.md`, `templates/skills/verify-plus/SKILL.md`, `templates/skills/review-plus/SKILL.md`, `templates/skills/debug-plus/SKILL.md`, `templates/skills/investigate/SKILL.md`
- Test: `tests/cli/template-content.test.ts`

**Test strategy:** `npx vitest run tests/cli/template-content.test.ts tests/skills/skill-definitions.test.ts`
**Mock check:** none.
**Gating evidence:** scoped run green.

- [x] **Step 1: Write failing test.** `it.each` over the five: description starts with `Deprecated:` and names the replacement; the first body line after the marker is a `> **Deprecated.**` note with the same replacement and the sentence that rig's hooks still apply.

  | skill | replacement |
  | --- | --- |
  | `tdd-plus` | `superpowers:test-driven-development` |
  | `verify-plus` | `superpowers:verification-before-completion` |
  | `review-plus` | `superpowers:requesting-code-review` |
  | `debug-plus` | `superpowers:systematic-debugging` |
  | `investigate` | `superpowers:systematic-debugging` |

  The `tdd-plus` and `verify-plus` notes add that in plain-superpowers sessions zero-defect stays advisory once TDD starts (spec trade-off).
- [x] **Step 2: Verify it fails.**
- [x] **Step 3: Implement.** Description prefix `Deprecated: use <replacement> directly (rig's hooks still apply); removed in the next major release.` plus the body note. Procedures unchanged.
- [x] **Step 4: Verify it passes** (including skill-definitions structural checks).
- [x] **Step 5: Commit** — `feat(skills): deprecate tdd+, verify+, review+, debug+ and investigate`.

### Task 6: Headroom deprecation, savings honesty, manifest

**Files:**
- Modify: `src/session/start.ts` (panel line near 206), `src/session/metrics.ts` (`formatSavingsReport`: rtk, jcodemunch and headroom lines), `templates/skills/savings/SKILL.md` (step 6 and example lines), `.github/dependency-versions.json` (remove headroom; superpowers notes record the three mapped skill names), `README.md` (only the generated "Tested against" line, via `npm run sync:versions`)
- Test: `tests/session/start.test.ts`, `tests/session/metrics.test.ts`, `tests/dependency-versions.test.ts`

**Test strategy:** `npx vitest run tests/session/start.test.ts tests/session/metrics.test.ts tests/dependency-versions.test.ts`
**Mock check:** `ExecFn` fake for `headroom perf` (environment detection; allowed).
**Gating evidence:** scoped run green; the rendered panel line and the three savings lines quoted from test output; `git diff README.md` showing only the Tested-against line changed.

- [x] **Step 1: Write failing tests.**
  - `start.test.ts`: with `headroomInitialized: true` the stderr summary contains `[DEPRECATED] rig's Headroom integration will be removed in the next major release` and `Token savings: what the evidence says`; absent otherwise; the agent-context lines do not contain it.
  - `metrics.test.ts`: rtk, jcodemunch and headroom lines each end with `tokens, not billed cost)` (or contain it inside the parenthetical, per the line's shape); the headroom line contains `deprecated`; existing assertions (`context layer`, `not summed`) still pass.
  - `dependency-versions.test.ts`: no headroom entry; the README line matches the manifest; superpowers notes mention `executing-plans`.
- [x] **Step 2: Verify they fail.**
- [x] **Step 3: Implement**, then `npm run sync:versions`.
- [x] **Step 4: Verify they pass.**
- [x] **Step 5: Commit** — `feat(session): deprecate the Headroom integration; label savings as tokens, not cost`.

### Task 7: Evals for what stays

**Depends on:** Task 4 (skill names)

**Files:**
- Modify: `evals/runner.ts` (grade all invariants), `evals/types.ts` (`InvariantKind` + optional `skill`), `evals/grade.ts` (new `extractToolUses`, matchers), `evals/scenarios.ts`, `evals/reduce.ts` (if it reads a single invariant), `evals/session-driver.ts` (per-scenario env for the agent-teams flag), `evals/README.md`
- Create: `evals/fixtures/loop-design-reachable.md`, `evals/fixtures/sdd-typed-dispatch.md`, `evals/fixtures/canned-skill-invoked.jsonl`, `evals/fixtures/canned-skill-not-invoked.jsonl`, `evals/fixtures/canned-sdd-typed-dispatch.jsonl`
- Test: `tests/evals/grade.test.ts`, `tests/evals/scenarios.test.ts`, `tests/evals/runner.test.ts`, `tests/evals/reduce.test.ts`, `tests/evals/session-driver.test.ts`

**Test strategy:** `npx vitest run tests/evals` (canned transcripts only).
**Mock check:** none — canned transcripts are recorded data.
**Gating evidence:** scoped run green. Live `npm run eval` is operator-gated, not part of this task.

- [x] **Step 1: Write failing tests.**
  - `grade.test.ts`: `extractToolUses(jsonl)` returns `{name, input}[]`; `extractToolUseNames` still returns names (wrapper); `matchSkillInvoked(uses, 'loop-design')` true with or without a namespace prefix, false otherwise; `matchTypedDispatch(uses)` true when an `Agent`/`Task` use has `subagent_type: 'implementer'`; `matchTeamOffer(text)` true on the sdd+ team-mode offer wording.
  - `runner.test.ts`: a two-invariant scenario fails when either fails and passes when both pass.
  - `scenarios.test.ts`: `loop-fit-positive` and `loop-optin-sections` prompts name `loop-design`; `loop-fit-negative`'s prompt names no skill and its invariants are `loop-optin-absent` + `skill-not-invoked` (`loop-design`); `loop-design-reachable` prompt names no skill and asserts `skill-invoked` (`loop-design`); `sdd-typed-dispatch` asserts `typed-dispatch`, and a team variant (env `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`) asserts `team-offer`; `phase-remap-tdd` asserts the failing run's hook output is an advisory; `divert-jcodemunch-used` unchanged.
  - `session-driver.test.ts`: a scenario's `env` reaches the spawned `claude -p`.
- [x] **Step 2: Verify they fail.**
- [x] **Step 3: Implement** the types, extractor, matchers, runner loop, per-scenario env, scenarios and fixtures; document each scenario in `evals/README.md`.
- [x] **Step 4: Verify they pass.**
- [x] **Step 5: Commit** — `feat(evals): grade all invariants; cover loop-design reach, sdd+ dispatch and the phase remap`.

### Task 8: Docs and README evidence section

**Depends on:** Tasks 1–7

**Files:**
- Modify: `README.md`, `docs/architecture.md`, `docs/getting-started.md`, `docs/agent-loops.md`, `docs/skill-wrapping.md`, `docs/dependency-watch.md`, `docs/extending.md`, `CLAUDE.md`
- Test: `./node_modules/.bin/markdownlint-cli2 '**/*.md'` (CI's docs command) and `npx vitest run tests/dependency-versions.test.ts`

**Test strategy:** docs lint plus the sync test.
**Mock check:** none.
**Gating evidence:** lint output with 0 issues; sync test green.

- [x] **Step 1: README.**
  - Replace "Using rig with Headroom" with **"Token savings: what the evidence says"**: rig reports tokens, not billed cost; the three studies cited as evidence about the class of tool, with their caveats (abstracts; open-weight models and estimated cost for Satish et al.); rig's replay benchmark (rtk ~12% of capped context, median per-command ratio 1.00); why Headroom specifically is deprecated (spec "Why"); Headroom keeps working on its own; keep the rtk global-hook conflict note.
  - Drop Headroom from the cockpit intro, the dependency-automation tool list and Related projects; the `/savings` example shows the new suffixes.
  - Skill chain: `loop-design`, `gated-plan`, `sdd+` with when-to-use; the five deprecated skills with replacements; `brain+`/`plan+` as aliases; the skill pointers and `skill_pointers` config key.
  - "Rig vs plain superpowers": Trajectory row names the new skills; a sentence that superpowers' scoped-execution skills drive rig's phase checks directly, the advisory-only trade-off, and that `typed_agent_enforcement: block` stops plain superpowers SDD's general-purpose dispatches.
  - Configuration block: add `skill_pointers`.
- [x] **Step 2: Other docs.** architecture.md (Layer 2 phase mapping and why it is scoped; typed-agent suppression; pointers; Layer 3 names/aliases/deprecations; Headroom deprecated; init install record); getting-started.md (skill list, installed files, `.rig-installed.json`, backups, uninstall table); agent-loops.md (new names; `verify+` row → `sdd+` wrap-up; `tdd+` row → superpowers TDD plus hooks); skill-wrapping.md (deprecation notes on the five rows; Scenario 1 example notes customizations are backed up on re-init); dependency-watch.md (headroom removed from the manifest); extending.md (customized skills and the install record); CLAUDE.md (Layer 3 line).
- [x] **Step 3: Run docs lint and the sync test; fix findings.**
- [x] **Step 4: Commit** — `docs: slim skill chain and Headroom deprecation (release N)`.

---

## Verification after all tasks

- `npm run lint` and the full `npm test` with the coverage gate.
- `npm run build`, then `rig init` in a scratch project twice (second time after editing `brain-plus/SKILL.md`): list `.claude/skills/`, show the backup and the report.
- Live session: invoke `superpowers:test-driven-development`, run a failing test, confirm an advisory; invoke `superpowers:brainstorming`, confirm the pointer appears once.
- Operator-gated: `npm run eval` for the loop-fit, reachability, sdd and phase-remap scenarios.

## Out of scope (release N+1 plan)

Removing the five skills, the alias stubs, the Headroom code and tests, deleting stale skill directories with `removeShippedFile`, the verify-harness count change, and the `feat/eval-baseline` arm changes.
