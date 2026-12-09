---
name: loop-design
description: "Use when designing a system that will run without a person driving it: scheduled or headless jobs, services that depend on third-party APIs, anything with a model or prompt in it, or software meant to run for months while its dependencies change. Adds a layered test-signal stack that tells you which part broke, plus an optional maintainer agent. Do not use for libraries, one-off scripts, interactive UI apps, or ordinary feature work; use superpowers:brainstorming for those."
argument-hint: "[system description]"
user-invocable: true
---

<!-- rig-generated -->

# loop-design — Signal Stack and Maintainer Trajectory

Wraps `superpowers:brainstorming`. Requires superpowers to be installed.

## Use when

- The system runs headless or on a schedule, depends on third-party APIs,
  contains a model or prompt, or must stay healthy for months while its
  dependencies change.
- You want a layered test-signal stack that localizes which part broke, and
  optionally a maintainer agent that runs it.

## Don't use when

- The work is a library, a one-off script, an interactive UI app, or ordinary
  feature work. Hand off to `superpowers:brainstorming` and stop here.

## Procedure

### Phase A: Harvest Context

1. Invoke the scout agent to map the current codebase:

   ```
   Agent(subagent_type="scout", prompt="Map the codebase structure for [system area]. Focus on: existing patterns, related modules, test infrastructure, and entry points.")
   ```

2. Read the project's CLAUDE.md for project-specific rules.

### Phase B: Design (delegate to superpowers:brainstorming)

1. Invoke `superpowers:brainstorming` with the enriched context.

2. **Loop-fit assessment** (within your own reasoning — do not ask unless fit
   signals are present). Check the emerging design against the fit guidance in
   `references/agent-loops.md`: headless/scheduled operation, external API
   contracts, model/evaluation components, long-lived operation. One-off
   scripts, interactive UI apps, and libraries do not fit — skip silently.

   If fit signals are present, ask the user **once**:

   > "This project fits the agent-loop pattern (headless operation / external
   > contracts / model components). Want the design to include a signal stack
   > and a maintainer trajectory? See `references/agent-loops.md` for what
   > that adds. Opting out costs nothing."

   If declined, do not re-ask this session. If accepted, walk the layering
   for this project: which layers apply, what signal each emits, where the
   primary/loop boundary sits, the autonomy ceiling, and the maintainer
   cadence — capture all of it in the design.

3. **Sizing scales; this overlay does not.** superpowers sizes the work only
   after it understands the request — a quick, clear task is done at once, a
   small change is agreed in chat, a project gets a written design with a
   builder check. The offer to skip the questions is conditional
   ([#2560](https://github.com/obra/superpowers/issues/2560)): it appears
   only when brainstorming started on its own — invoking `/loop-design`
   dispatches the skill by name, so this path never sees the offer. (The user
   can still wave the questions off themselves; the coverage below applies
   there too.) Whichever size the wrapped skill picks (or the user overrides
   to), apply the overlay in full — scout context (Phase A composes with the
   wrapped skill's read-first pass, it does not replace it), the loop-fit
   assessment, and the checklist below. On a quick task or a chat change the
   deliverable may be a short answer or an agreed paragraph rather than a
   design document, but the opt-in question is still asked when fit signals
   are present — including on the skip-the-questions path, where the base
   skill considers itself done: skipping its questions is not opting out of
   the loop trajectory. The opt-in composes with the wrapped skill's
   owns-the-choices step
   ([#2482](https://github.com/obra/superpowers/issues/2482)): treat the
   signal-stack/maintainer question as one of the how-it-gets-made choices
   the user can own. When a written design is produced, confirm the checklist
   before handover so the loop sections ride through the builder check with
   the rest of the document. Never skip the overlay because the base skill
   took a small path.

### Phase C: Validate

- [ ] **If loop trajectory opted in:** signal stack defined for each applicable layer (signal + failure meaning)
- [ ] **If loop trajectory opted in:** primary system operable with the loop disabled
- [ ] **If loop trajectory opted in:** autonomy ceiling and orchestrator-owned gates stated
- [ ] Opt-in question asked once when fit signals were present (or the system does not fit)

## Output

Return the validated design, including the signal-stack section when opted in,
to feed into `/gated-plan`.

## Skill Chain

After completing loop-design, the next step is:

- Invoke `/gated-plan` to create the implementation plan from this design

## Completion

Report one of these states when the skill finishes:

- **DONE** — Design validated, ready for `/gated-plan`. All checklist items confirmed.
- **DONE_WITH_CONCERNS** — Design complete but has open questions or risks to address in planning.
- **BLOCKED** — Cannot proceed (missing context, unclear requirements, external dependency).
- **NEEDS_CONTEXT** — Need user input to resolve an ambiguity or make a design decision.
