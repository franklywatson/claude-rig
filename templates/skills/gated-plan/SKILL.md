---
name: gated-plan
description: "Use when writing a plan that subagents will execute (sdd+), especially one with several independent tasks that could run in parallel, or when a loop-design design exists. Gives each task a gating signal and explicit Depends on: edges so team mode can run independent tasks in parallel safely. Do not use for small or single-task changes, or for plans you will execute inline; use superpowers:writing-plans."
argument-hint: "[plan description]"
user-invocable: true
---

<!-- rig-generated -->

# gated-plan — Plans With Gates

Wraps `superpowers:writing-plans`. Requires superpowers to be installed.

## Use when

- Subagents will execute the plan (`/sdd+`), especially with several
  independent tasks that could run in parallel.
- A `loop-design` design exists and its signal stack must gate the tasks.

## Don't use when

- The change is small or single-task, or you will execute the plan inline.
  Hand off to `superpowers:writing-plans` and stop here.

## Procedure

### Phase A: Load Context

1. Read the design (from the current session or a saved spec).

2. When you need to explore the codebase (verify file paths, check dependencies, find related modules), use the scout agent:

   ```
   Agent(subagent_type="scout", prompt="Map the codebase structure for [area]. Focus on: dependencies, test files, and related modules.")
   ```

### Phase B: Create Plan (delegate to superpowers:writing-plans)

1. Invoke `superpowers:writing-plans` with the enriched context.

2. Keep steps decision-level: a test step names the test and its assertions,
   a code step gives the exact signature and file with the spec's **pinned**
   values, a verification step gives the command and its passing output.

3. **`Spec:` pointer.** The plan's header carries a `Spec:` line naming the
   design — the document path plus a one-line scope summary:

   ```
   **Spec:** docs/designs/<slug>.md — <one line: what was approved and when>
   ```

   superpowers requires this line natively in its plan header; its SDD setup
   reads it, and `sdd+` hands it to the spec-reviewer as the compliance
   reference. If there is no design document (a spike, or a small change),
   write `**Spec:** none — no design document; ask on conflict` rather than
   omitting the line, so the controller stops to ask instead of inferring.

4. **If the design includes a loop/signal-stack section** (see
   `references/agent-loops.md`): order the plan signal-stack-first — harness
   tasks (golden tests, contract probes, calibration harness, dry-run rig,
   telemetry store) come before or alongside the features they gate, because
   the assembly process uses the stack to verify itself as it builds. Then:
   - Each task names its **gating signal** (which layer's signal proves it done)
   - The maintainer deployment is a late task, after the primary system's
     acceptance criteria pass
   - Rollout gates (credentials, schedule enablement, live writes) are
     explicitly reserved to the user — never automated in any task

5. **Independence contract** (consumed by sdd+ team mode): every task's
   `**Files:**` list must be exhaustive — include shared test files a task
   extends (a tests file touched by several tasks makes them dependent).
   Where ordering matters even without file overlap, add an explicit
   `Depends on: Task N` line under the task header. A pair of tasks is
   parallelizable only when their Files lists are disjoint AND neither
   depends on the other.

6. **Review Focus section** (native upstream — superpowers defines it in the
   plan header and checks it in self-review). Confirm the section is present
   and complete: up to five inputs or failure modes the design implies but no
   task's tests exercise, each pinned by a test in the task that owns the
   code (name the task and the test). Omit the section only when every
   spec-implied failure mode is already covered by a task's tests — an empty
   Review Focus is a claim nothing was missed, so make it consciously.

### Phase C: Validate Plan

- [ ] Every task has a test strategy and evidence criteria
- [ ] Plan references exact file paths (no TBDs)
- [ ] `Spec:` pointer present (or explicitly `none`)
- [ ] Every task's `**Files:**` list is exhaustive; ordering-only coupling carries `Depends on:`
- [ ] **If the design has a signal stack:** signal-stack-first ordering and a gating signal per task
- [ ] Review Focus present, or consciously omitted with coverage verified

## Output

Save the plan to `docs/plans/`.

## Skill Chain

After completing gated-plan, the next step is:

- Invoke `/sdd+` to execute the plan via typed subagents (implementer → spec-reviewer → code-reviewer)

## Completion

Report one of these states when the skill finishes:

- **DONE** — Plan saved to `docs/plans/`, all validation checklist items confirmed.
- **DONE_WITH_CONCERNS** — Plan complete but has open questions or tasks needing refinement.
- **BLOCKED** — Cannot proceed (missing design, unclear requirements).
- **NEEDS_CONTEXT** — Need user input to resolve a task scope or dependency question.
