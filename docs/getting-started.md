# Getting Started

## Prerequisites

- [Claude Code](https://claude.ai/code) CLI installed and configured
- Node.js 18+ (22.12+ recommended -- older versions print engine warnings on `npm install`, and the test suite does not start on Node 18)
- [superpowers](https://github.com/obra/superpowers) -- base skills framework.
  **Required.** Install via the Claude Code plugin marketplace:
  `/plugin install superpowers@claude-plugins-official`. Rig's skills
  (`loop-design`, `gated-plan`, `sdd+`) wrap `superpowers:*` skills, and rig's phase
  checks key off superpowers' skill names — without superpowers the chain won't function.
  (rig detects it via `~/.claude/plugins/installed_plugins.json`.)
- A project you want to add guardrails to

Strongly recommended:

- [rtk](https://github.com/rtk-ai/rtk) -- token-optimized command proxy.
  The tool router redirects shell commands through rtk when available,
  saving 60-90% on token usage for common dev operations.
- [jcodemunch](https://github.com/jgravelle/jcodemunch-mcp) -- indexed code
  search MCP server. Powers the scout agent for cross-repo indexing and
  serves as the tool router's fallback for `grep`/`find`/`cat` redirection.
  Rig detects it via PATH or via the MCP server command registered in Claude
  Code's config -- if session-start reports it as not detected despite a
  working install, check `claude mcp list` for the registration.
  Note: jcodemunch indexes up to 2000 files per folder by default. For
  larger projects, increase `max_folder_files` in `~/.code-index/config.jsonc`.
  Rig emits a `[WARNING]` at session start when files are skipped.
- [graphify](https://github.com/safishamsi/graphify) -- knowledge graph builder.
  Powers the scout agent's relationship traversal alongside jcodemunch's symbol
  search. When installed, rig auto-builds graphs at session start and provides
  god nodes (core abstractions ranked by connection density), module communities
  (clustered subsystems), and dependency path queries via MCP tools. Graphify
  rebuilds via its own git hooks; rig detects the existing graph and auto-builds
  on first use if needed. Note: graphify has no file-count or AST-recursion
  limit; only the HTML visualization is skipped above 5000 nodes (graph.json
  and GRAPH_REPORT.md are always produced).

## Install and initialize

```bash
# Clone and build rig
git clone https://github.com/franklywatson/claude-rig.git
cd claude-rig
npm install
npm run build

# Link globally so `rig init` works anywhere
npm link

# Go to your project and initialize
cd /path/to/your/project
rig init

# Optional: pre-authorize common tools to reduce permission prompts
rig init --broad-permissions
```

This generates:

| Path | Purpose |
| ---- | ------- |
| `.claude/hooks/scripts/pre-tool-use.ts` | Tool router -- redirects grep/find/cat to better tools |
| `.claude/hooks/scripts/post-tool-use.ts` | Enforcement -- stale tests, constitutional, zero-defect |
| `.claude/hooks/scripts/session-start.ts` | Auto-indexes your project on session start |
| `.claude/skills/loop-design/` | Loop-fit assessment and opt-in signal-stack design |
| `.claude/skills/loop-design/references/agent-loops.md` | Signal-stack / maintainer-loop reference |
| `.claude/skills/gated-plan/` | Plans whose tasks name gating signals and `Depends on:` edges |
| `.claude/skills/gated-plan/references/agent-loops.md` | Same reference, installed for gated-plan |
| `.claude/skills/sdd-plus/` | Subagent-driven plan execution with typed agents |
| `.claude/skills/savings/` | Session token savings report |
| `.claude/skills/verify-harness/` | Installation verifier |
| `.claude/skills/brain-plus/`, `plan-plus/` | Alias stubs pointing to loop-design / gated-plan (removed in the next major release) |
| `.claude/skills/tdd-plus/`, `verify-plus/`, `review-plus/`, `debug-plus/`, `investigate/` | Deprecated: use the superpowers skills directly (removed in the next major release) |
| `.claude/.rig-installed.json` | Install record: sha256 of every file rig wrote, used to decide replace vs back up on re-init |
| `.claude/agents/scout.md` | Cross-repo scout agent |
| `.claude/agents/code-reviewer.md` | Typed code-quality reviewer (read-only tools) |
| `.claude/agents/spec-reviewer.md` | Typed spec-compliance reviewer (read-only tools) |
| `.claude/agents/implementer.md` | Typed task implementer |
| `.claude/settings.json` | Hook registrations (merged, not overwritten) |
| `.harness.yaml` | Enforcement configuration |

## Reducing permission prompts

Claude Code requires agents to use absolute paths (a system-prompt requirement).
This means common shell operations like `ls /project/src/` trigger a permission prompt for
each new path pattern, which can feel like a lot of approvals.

Use `--broad-permissions` to pre-authorize common read-only operations:

```bash
rig init --broad-permissions
```

This adds the following to `.claude/settings.json` `permissions.allow`:

```
mcp__jcodemunch__*     # jcodemunch MCP tools (symbol search, file tree)
mcp__graphify__*       # graphify MCP tools (knowledge graph)
Bash(cat /tmp/rig-session-*)  # session cache reads (savings skill)
Bash(ls /tmp/rig-session-*)
Read(//tmp/rig-session-*.json)
Read(//private/tmp/rig-session-*.json)
Bash(npx:*)            # hook scripts use npx tsx
Bash(rtk:*)            # rtk token-optimized commands (when rtk detected)
Bash(ls:*)             # broad bash read-ops
Bash(cat:*)
Bash(grep:*)
Bash(find:*)
Bash(which:*)
Bash(node:*)
Bash(npm:*)
```

Without the flag, only the secret-file deny list is written (`Read(**/secrets/**)` etc.) —
no allow entries are added and you control approvals yourself.

The `--broad-permissions` flag is idempotent: running `rig init --broad-permissions` again
after the first time will not duplicate entries.

## Verify installation

Start a Claude Code session in your project and run:

```
/verify-harness
```

This runs a 38-point checklist confirming hooks, skills, agents, and config are correctly wired.

## Use the skill chain

Rig keeps three skills with rig-unique value, invoked as slash commands:

```
/loop-design -> Design a system that runs unattended: signal stack, optional maintainer agent
/gated-plan  -> Write a plan whose tasks name gating signals and Depends on: edges
/sdd+        -> Execute a gated plan via typed subagents (implementer -> spec-reviewer -> code-reviewer)
/savings     -> Report token savings (tokens, not billed cost) from rtk/jcodemunch this session
```

Each skill opens with a Use when / Don't use when block and hands mismatched
work to the superpowers skill (`superpowers:brainstorming`, `writing-plans`,
`executing-plans`). After `superpowers:brainstorming` or `superpowers:writing-plans`
runs, rig adds a one-line pointer to `loop-design` or `gated-plan`/`sdd+` once per
session (`rules.workflow.skill_pointers: silent` turns it off).

**Deprecated (removed in the next major release):** `/tdd+`, `/verify+`,
`/review+`, `/debug+` and `/investigate`. Use `superpowers:test-driven-development`,
`verification-before-completion`, `requesting-code-review` and
`systematic-debugging` directly; rig's hooks still apply, because
`test-driven-development` and `executing-plans` enter the `tdd+` phase and
`subagent-driven-development` enters `sdd+`. `/brain+` and `/plan+` still work as
alias stubs that point to `/loop-design` and `/gated-plan`.

The chain is ordered by convention rather than hard gates: the phase tracker's
one prerequisite is that `verify+` requires a prior `tdd+` or `sdd+` visit. `/sdd+`
is the execution path for plans with independent tasks; its wrap-up runs every
signal-stack layer's signal and the full suite. During `/loop-design`, projects
that fit the agent-loop pattern are offered an opt-in signal-stack trajectory
(see the agent-loops reference installed into `loop-design/references/`).

## Team mode (experimental)

When Claude Code's experimental agent-teams feature is enabled
(`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`), session start reports
`agent-teams: available (experimental)` and `/sdd+` can execute a plan's
**independent** tasks as parallel teammates instead of dispatching them one at
a time.

During `/sdd+` preflight, rig computes task independence from the plan's
contract — tasks are independent when their `**Files:**` lists are disjoint and
neither carries a `Depends on:` marker. When two or more tasks are pairwise
independent and `rules.workflow.team_execution` is not `never`:

- at `offer` (the default), rig asks once whether to run them as parallel
  teammates;
- at `auto`, rig uses team mode without asking.

The topology is **teammates implement, the lead reviews and merges**: rig spawns
at most three worktree-isolated `implementer` teammates, each claiming one
unblocked task and pushing its own `<plan-branch>-task-N` branch. The session
(lead) runs the two-stage spec/code review on each completed branch and merges
approved branches into the plan branch in dependency order, re-running the suite
after each merge.

Team mode is strictly additive. When the flag is absent, `team_execution` is
`never`, the offer is declined, or no two tasks are independent, `/sdd+` falls
back to the same sequential implementer → spec-reviewer → code-reviewer dispatch
it has always used — byte-for-byte unchanged. See
[architecture.md](architecture.md) "Subagent operations" for the full
parallelism model and the worktree hook-coverage note.

## Configure enforcement

Edit `.harness.yaml` to adjust enforcement levels:

```yaml
rules:
  stale_tests:
    enforcement: advise        # Change to "block" to reject edits without tests
    grace_period: 0            # Turns before flagging
  test_scope:
    enforcement: advise
    allowed_unscoped: [vitest watch, jest --watch]
  constitutional:
    no_mocks: advise             # Set to "block" for strict, "silent" to disable
    evidence_only: block
    full_accounting: advise
  zero_defect:
    tolerance: strict
    unrelated_errors: advise     # silent|advise|block — how to handle pre-existing failures
  workflow:
    branch_discipline: advise    # block | advise | silent — git commit/push on a protected branch
    protected_branches: [master, main]
    isolation_strategy: auto     # auto | branch | worktree
    team_execution: offer        # offer | auto | never — parallel teammates for independent tasks (needs the experimental agent-teams flag)
    typed_agent_enforcement: advise  # block | advise | silent — during sdd+/review+, steer general-purpose dispatches to typed agents
    skill_pointers: advise       # advise | silent — pointers to loop-design / gated-plan after superpowers brainstorming / writing-plans (block behaves as advise)
```

**Branch discipline (`rules.workflow`):** when you commit or push on a branch
listed in `protected_branches`, rig advises on the first occurrence and every
10th suppressed occurrence thereafter (or blocks, at
`block` level; `silent` disables the rule entirely). The same rule drives a
session-start hint when the session opens on a protected branch.
`isolation_strategy` controls what rig recommends instead: `worktree` or
`branch` force one answer, while `auto` resolves on a single signal — a dirty
working tree means a worktree (keeps in-flight work untangled), a clean tree
means a plain feature branch (`resolveIsolationStrategy`). Separately from the
config resolver, the `tdd+`/`sdd+` preflight (skill guidance, not config)
recommends a worktree when the plan is multi-task or the tree is dirty.

**Levels:**

| Level | What happens |
| ----- | ------------ |
| `block` | PreToolUse rejects the tool call; PostToolUse feeds the violation back to the agent as an error (exit 2) |
| `advise` | Advisory injected into the agent's context via `additionalContext` JSON, tool call proceeds |
| `silent` | Logged only, no visible output |

### Local overrides

`.harness.yaml.local`, if present, is merged over `.harness.yaml` — same
format, same merge semantics, highest precedence. `rig init` adds it to
`.gitignore`, so machine-specific levels (a stricter `zero_defect` on your
workstation, one rule silenced during a refactor) stay out of the shared
config. Absent or malformed, it changes nothing. Delete it to return to
project-wide settings; hooks read the config fresh on each invocation.

## How the hooks work

### PreToolUse: Tool Router

When Claude tries to run a shell command like `grep -r "pattern" src/`, the pre-tool-use hook intercepts it:

1. **Classifies intent** -- `grep` becomes `text_search`
2. **Checks environment** -- rtk available? jcodemunch indexed?
3. **Resolves** -- redirects to the best available tool, or allows the original command

### PostToolUse: Enforcement Pipeline

After each tool use, the post-tool-use hook runs three checks:

1. **Stale tests** -- Did you edit source files without updating tests?
2. **Constitutional** -- Are there mocks in stack/E2E test files? (mocks are appropriate in unit tests; configurable — set `no_mocks: silent` to disable)
3. **Zero defect** -- Do the test results show failures? (phase-aware: during `tdd+`/`sdd+` a failing run is the expected RED step, so a block is downgraded to advisory;
   the block applies only outside those phases, e.g. the deprecated `verify+`;
   `sdd+`'s wrap-up requires a green suite by the skill's own rule, and in a plain-superpowers session where the phase stays `tdd+` it stays advisory.
   In any phase, a failure in a test file the session wrote or edited is a RED test and only advises, and failures in files you have not changed are
   pre-existing and advise under the default `unrelated_errors: advise`; what blocks is a test you did not touch failing after you changed its source)

Each check returns a violation message or null. Advise-level violations are
emitted as agent-visible `additionalContext` (the agent sees them next to the
tool result); block-level violations exit 2 so the agent receives them as an
error. A fourth check, **test scope**, runs in the PreToolUse hook: during
`tdd+`/`sdd+` phases a full-suite run (e.g. `npm test`) gets a scoped-run
suggestion before it executes.

A Bash command that exits non-zero reaches the same script through the
`PostToolUseFailure` event. An explicit `is_interrupt: true` skips enforcement.
For other Bash failures, only the zero-defect check runs, plus a fixed advisory
for three compound chains (`npm run build && npm test`, `npm test && npm run lint`
and `npx vitest run && npm run lint`) when their test section reports a failed
file. Run the test step on its own to confirm its exit status.

### Session Start: Auto-indexing

When a Claude Code session starts, the session-start hook:

1. Detects available tools (rtk, jcodemunch, graphify)
2. Auto-indexes the project via jcodemunch if not already indexed
3. Captures graphify graph stats (nodes, edges, communities) when available
4. Caches results for the session (4-hour env TTL; delete `/tmp/rig-session-*.json` to force immediate re-detection)

## Re-initialize

To regenerate templates (e.g., after updating rig):

```bash
rig init --force
```

This overwrites existing hook and skill templates but preserves your `.harness.yaml` config and any custom settings in `.claude/settings.json`.

`rig init` records a sha256 of every file it writes in `.claude/.rig-installed.json`.
A rig file that still matches its record is replaced silently. A file you edited,
or one installed before the record existed, is first renamed to
`<file>.rig-backup` (then `<file>.rig-backup.1`, `.rig-backup.2`, ...) and
reported on the console, so customized skills are never lost. This also covers
the `brain-plus`/`plan-plus` stubs that replace the old skills.
`rig init` never rewrites an existing `.harness.yaml`; new rule sections added
in later releases (e.g. `workflow:`) apply via built-in defaults even when
absent from your file.

## Uninstall

`.claude/` can also hold your own hooks, skills, and agents, so remove only
what rig installed:

1. In `.claude/settings.json`, remove the hook commands under
   `hooks.PreToolUse`, `hooks.PostToolUse`, `hooks.PostToolUseFailure`, and `hooks.SessionStart` that run
   `pre-tool-use.ts`, `post-tool-use.ts`, or `session-start.ts` from
   `.claude/hooks/scripts/`. Leave any other hooks in those arrays in place.
2. Delete the files rig generated (and `.claude/.rig-installed.json`, the install
   record; any `*.rig-backup` files are copies of your own edits, keep or delete as you like). Hook scripts carry `@rig-generated`;
   skills, references, and agents carry `<!-- rig-generated -->`. The marker
   stays after local edits, so save anything you customized first.

   | Location | Installed by rig |
   | --- | --- |
   | `.claude/hooks/scripts/` | `pre-tool-use.ts`, `post-tool-use.ts`, `session-start.ts` |
   | `.claude/skills/` | `loop-design/`, `gated-plan/`, `sdd-plus/`, `verify-harness/`, `savings/`, and the alias/deprecated `brain-plus/`, `plan-plus/`, `tdd-plus/`, `verify-plus/`, `review-plus/`, `debug-plus/`, `investigate/` |
   | `.claude/` | `.rig-installed.json` |
   | `.claude/agents/` | `scout.md`, `code-reviewer.md`, `spec-reviewer.md`, `implementer.md` |

3. Remove `.harness.yaml` and any `.harness.yaml.local` you created, the
   rig-managed block in `.gitignore` (between
   `# --- rig-managed (do not edit below) ---` and `# --- end rig-managed ---`),
   and `graphify-out/` if you no longer use the graph.
4. Review `permissions` in `.claude/settings.json`: rig merges its entries
   into your existing allow and deny lists.

The session cache is optional to clear. `/tmp/rig-session-*.json` files are
per session and record their project in a `cwd` field;
`/tmp/rig-rtk-rewrite-failures.log` is shared by every rig project.

## Next steps

- Read [docs/architecture.md](architecture.md) for the full system design
- Read [docs/extending.md](extending.md) to add custom enforcement checks and skills
- Read [docs/skill-wrapping.md](skill-wrapping.md) to wrap superpowers skills
  with domain-specific enforcement (security, compliance, performance)
- Read [docs/troubleshooting.md](troubleshooting.md) when permission prompts,
  cache state, or tool detection misbehave
- Run `npm run eval` (see [evals/README.md](../evals/README.md)) for behavioral
  evals — live `claude -p` runs that check skill-chain behavior the
  deterministic suite can't, with model-robust invariants for drift detection
