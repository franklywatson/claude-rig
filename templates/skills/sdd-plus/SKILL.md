---
name: sdd+
description: "Use to execute a gated plan with 3+ tasks, where typed reviewers and per-task review are worth the extra tokens. With agent-teams enabled and independent tasks, runs them in parallel. Do not use for tightly coupled or small plans; use superpowers:executing-plans or work inline."
argument-hint: "[plan file path]"
user-invocable: true
---

<!-- rig-generated -->

# sdd+ — Subagent-Driven Development

Wraps `superpowers:subagent-driven-development`. Requires superpowers to be
installed. Use `superpowers:executing-plans` instead when tasks are tightly coupled or the plan is
small — subagent execution costs more tokens and pays off on independent,
parallelizable tasks.

Each plan task gets a fresh implementer subagent per task, followed by a
spec-reviewer and a code-reviewer; the whole plan runs without pausing between tasks.

## Typed Dispatch Override

This project ships typed agent definitions in `.claude/agents/`. Where the
delegated superpowers skill instructs `Task tool with general-purpose type`,
instead dispatch the typed agent and pass only the per-task payload — the
role content lives in the agent definition:

- Implementation → `Agent(subagent_type="implementer", prompt=<full task text from plan + scene-setting context + working directory>)`
- Spec compliance review → `Agent(subagent_type="spec-reviewer", prompt=<task requirements + implementer's report>)`
- Code quality review → `Agent(subagent_type="code-reviewer", prompt=<DESCRIPTION + PLAN_OR_REQUIREMENTS + BASE_SHA + HEAD_SHA>)`

If a typed agent is unavailable (definition deleted), fall back to a general-purpose
subagent using the superpowers prompt template for that role.

## Plan Handoff: Subagent-driven (superpowers #2258/#2318; unchanged in 7.0.1)

Since 6.4.1 (unchanged through 7.0.1, where the handoff lives in
writing-plans' Execution Handoff), the superpowers plan handoff offers two
execution approaches — Subagent-driven and Native (inline: the session
implements every task itself) — and recommends one for the plan with a
reason. When the delegated skill asks, answer **Subagent-driven**: this
overlay's typed per-task
dispatch (implementer → spec-reviewer → code-reviewer; batching still
declined per #2078) is load-bearing here. rig's native/inline peer is `tdd+`
— the session implementing the plan itself under scoped-run enforcement.
Choose between them once, at the plan level, before execution starts; do not
let the handoff switch to Native mid-plan (Step 1.7's typed-agent steering
backstops this during sdd+ phase).

## Procedure

### Phase A: Load Plan

1. Load the gated plan (see `gated-plan`) from `docs/plans/` or `docs/superpowers/plans/` (or the path
   given in arguments). If it carries a `Spec:` pointer, load the design it
   names — superpowers' SDD setup reads that pointer (unchanged through
   7.0.1; the pointer landed via
   [#2086](https://github.com/obra/superpowers/issues/2086)): the spec is the
   authority the plan argues from, and conflicts inside the plan resolve
   against it. The design is also the reference the spec-reviewer reviews
   against. If the pointer is absent, do not infer a spec: treat a genuine
   conflict as ambiguity and stop to ask (7.0.1's SDD instead ledger-marks
   spec-less rulings as provisional and keeps going — rig stays stricter and
   asks).
2. Load active enforcement rules from session context (see session-start
   output) — include them in every implementer dispatch prompt.
3. If the plan defines a signal stack, note each task's named gating signal:
   that signal is the task's completion gate, and the implementer dispatch
   prompt must say so.
4. If branch discipline is active (see session-start output) and you are on a
   protected branch, create an isolated workspace before implementing — a
   worktree (`superpowers:using-git-worktrees`) when the plan is multi-task or
   the working tree is dirty, a plain feature branch otherwise.

5. **Team-mode preflight.** If session-start reported `agent-teams: available
   (experimental)` AND `rules.workflow.team_execution` is not `never`:
   compute task independence from the plan's contract (disjoint `**Files:**`
   lists AND no `Depends on:` marker either way). If ≥2 tasks are pairwise
   independent: at `offer`, ask once — "Team mode available: tasks [N, M, …]
   are independent — run them as parallel teammates? Sequential otherwise." —
   and proceed per the answer; at `auto`, use team mode without asking. In
   every other case (flag absent, `never`, declined, no independent pairs),
   use the standard sequential dispatch below, unchanged.

### Phase B: Execute (delegate to superpowers:subagent-driven-development)

1. Invoke `superpowers:subagent-driven-development` with the loaded plan.
2. Per task, apply the Typed Dispatch Override above:
   implementer → spec-reviewer → code-reviewer.
3. Spec gaps or quality issues route back to a fresh implementer dispatch
   with the reviewer's findings included in the payload.
4. Do not pause between tasks. Stop only for BLOCKED you cannot resolve,
   genuine ambiguity, or plan completion.
5. Parallelism: this plan's tasks run **sequentially** — they share a branch
   and usually files, so one implementer at a time per branch/worktree (the
   wrapped skill's no-parallel rule applies within the plan). Orthogonal work
   *outside* this plan (a different branch, disjoint files, no merge-order
   dependency) may proceed concurrently in its own worktree; reviewers are
   read-only and always safe to run in parallel.
6. **Dispatch one implementer per task — do not batch.** superpowers (since
   6.3.0, still offered in 7.0.1 — the guidance now loads from the skill's
   references/batching.md after the #2565 compaction restructure) lets its
   controller batch small same-shape tasks into a single dispatch
   ([#2078](https://github.com/obra/superpowers/issues/2078)). Decline that
   here: the per-task dispatch is load-bearing for this overlay, not ceremony.
   One dispatch = one task = one branch = one two-stage review = one merge in
   dependency order. A batched dispatch collapses that chain into a single
   multi-task branch, so the lead can no longer review and merge tasks
   independently, a worktree-isolated implementer no longer maps onto
   `<plan-branch>-task-N`, and one task's spec finding re-runs the whole
   batch. In sequential mode every task already shares this plan's worktree,
   so "batch only tasks that share a worktree" would enable batching on
   nearly every run — the token saving is not worth losing per-task review
   granularity. (Team mode needs no ruling: its tasks are dispatched to
   separate worktrees by construction.)
7. **Test scope in the loop: scoped runs; the full suite runs at wrap-up** (same
   ruling as tdd+, and the test-scope hook is active during sdd+ phase).
   Implementers iterate on the task's named tests, not the project suite —
   superpowers' #2110 full-suite-during-the-loop guidance (since 6.4.1,
   unchanged in 7.0.1) is deliberately declined (see tdd+'s "Deliberate
   divergence" note); the
   wrap-up full-suite run must be green before reporting DONE (the skill's
   completion rule; in the sdd+ phase the zero-defect hook surfaces failures
   as an advisory rather than blocking). If an
   implementer's run surfaces a failure in a test it did not author, its
   report must name that failure — the lead routes it to the owning task
   rather than letting it hide until wrap-up.

### Phase B-team: Team execution (when team mode is on)

1. Create a team named after the plan (e.g. `sdd-<plan-slug>`); the team's
   shared task list mirrors the plan: one entry per plan task, with
   `Depends on:` markers encoded as blocked-by edges so only unblocked tasks
   are claimable.
2. Spawn implementer teammates — at most 3, and never more than the number of
   currently-unblocked independent tasks. Each is the typed `implementer`
   agent, worktree-isolated, joined to the team with a distinct name. Each
   teammate's standing instructions: claim one unblocked task, execute it on
   its own branch (`<plan-branch>-task-N`) off the plan branch following the
   task's TDD steps exactly, push the branch, mark the task complete, then
   claim the next unblocked task or go idle.
3. **Lead loop (you):** on each task-completion notification, run the
   standard two-stage review from Phase B (spec-reviewer, then code-reviewer)
   against that task's branch. Route review findings back as new blocked
   tasks assigned to a fresh implementer dispatch. Merge each approved task
   branch into the plan branch in dependency order — one merge at a time,
   re-running the suite after each merge.
4. When all plan tasks are complete and merged: send each teammate a shutdown
   request, delete the team, and continue to Phase C as in sequential mode.
5. Turn budgets, worktree isolation, and enforcement apply to teammates
   exactly as to any typed implementer dispatch (see architecture.md
   "Subagent operations", including the worktree hook-coverage note).

### Phase C: Wrap Up

1. Confirm every plan task is committed and its checkboxes are complete.
2. If the plan defines a signal stack, run every applicable signal-stack
   layer's signal and report each layer's result (pass / diff / drift / trace).
3. Run the full test suite and show its output; a green suite is the gate.
   The test-scope advisory will fire on this one full-suite run; that is
   expected here. In the sdd+ phase the zero-defect hook reports failures as
   an advisory, not a block, so you must not report DONE on a red suite.
4. Report per-task status (DONE / DONE_WITH_CONCERNS) with commit SHAs.

## Skill Chain

After completing sdd+, continue with `superpowers:requesting-code-review`
and then `superpowers:finishing-a-development-branch`.

## Completion

- **DONE** — All plan tasks implemented, reviewed, and committed.
- **DONE_WITH_CONCERNS** — Plan complete; reviewer concerns noted for follow-up.
- **BLOCKED** — A task cannot proceed; details and attempted resolutions listed.
- **NEEDS_CONTEXT** — User input required to resolve ambiguity.
