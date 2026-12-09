# rig

![Tests](https://github.com/franklywatson/claude-rig/actions/workflows/test.yml/badge.svg)
![Coverage Gate](https://github.com/franklywatson/claude-rig/actions/workflows/coverage.yml/badge.svg)
![Docs Quality](https://github.com/franklywatson/claude-rig/actions/workflows/docs.yml/badge.svg)

A cockpit for your [Claude Code](https://claude.ai/code) tooling stack.
[rtk](https://github.com/rtk-ai/rtk),
[jcodemunch](https://github.com/jgravelle/jcodemunch-mcp),
[graphify](https://github.com/Graphify-Labs/graphify), and
[superpowers](https://github.com/obra/superpowers) are each excellent
instruments on their own — rig is the panel that wires whichever of them you
have installed into one place, with plug-and-play detection, programmatic
routing, and a single pane of visibility.

## The cockpit

Each tool in the stack answers one question well: rtk (cheap shell output),
jcodemunch (what exists in the code), graphify (how it connects), superpowers
(process discipline). Run them separately
and you carry the integration burden — remembering which is installed, which
to reach for, and what each is saving you. Rig carries it instead:

- **Plug-and-play detection** — session start probes the whole panel (PATH,
  MCP registrations, proxy markers, the experimental agent-teams flag),
  auto-indexes the project, auto-builds the knowledge graph, and reports what's
  online. Install a tool and it joins the panel; remove one and rig degrades
  gracefully (jcodemunch-only analysis when graphify fails, pass-through when
  rtk is absent, general-purpose subagents when typed agents are deleted,
  sequential dispatch when agent-teams is off).
- **Routing, not memory** — PreToolUse hooks steer every operation to the best
  instrument available right now. You never have to remember the stack exists.
- **One pane of glass** — `/savings` reports every layer side by side (tool
  layer, graph stats), each line labeled "tokens, not billed cost";
  `/verify-harness` is a 38-point preflight check; session start prints the
  panel status every time you sit down.

## What it does

Rig installs the cockpit into a Claude Code project:

- **Tool Router** -- intercepts shell commands via PreToolUse hooks, transparently rewrites
  `grep`/`find`/`cat`/`git` (including inside pipes and `&&` chains) to rtk when available, except when the output
  goes to a program or a file (pipes into `wc`/`grep`/`jq`, `$(...)`, redirects, `--porcelain`-style flags) (via `updatedInput` paired with `permissionDecision: "allow"`;
  the rewrite was applied in both default and `bypassPermissions` modes when tested on Claude Code 2.1.328);
  advises on native Read/Grep/Glob when jcodemunch is indexed;
  diverts high-value Bash reads/searches (big-file `cat`, identifier `grep`) to jcodemunch instead of rtk
  (`tool_routing.jcodemunch_divert`); blocks `sed -i` and rtk code-reading (`rtk read`/`rtk smart`) on code files
- **Enforcement Pipeline** -- PostToolUse hooks check stale tests, constitutional rules (real dependencies in stack/E2E tests),
  and zero-defect status (with pre-existing failure classification); a PreToolUse test-scope check redirects full-suite runs
  to scoped tests during `tdd+`/`sdd+`, and configurable branch/PR discipline with worktree-aware isolation advice guards
  commits on protected branches. Advisories reach the agent as `additionalContext`; blocks exit 2
- **Skill Chain** -- three skills with rig-unique value: `loop-design` (opt-in signal-stack design),
  `gated-plan` (plans whose tasks name their gates and dependencies) and `sdd+` (execution via typed agents:
  `code-reviewer`, `spec-reviewer`, `implementer`, installed into `.claude/agents/`), plus `savings`.
  Scoped execution phases are tracked from superpowers' own skills, so the hooks apply in plain superpowers sessions too
- **Scout Agent** -- cross-repo indexing agent that builds a typed `CodebaseMap`
  for context injection, enriched with graphify relationship data (god nodes,
  module communities, dependency paths) when available

> **Tested against:** rtk 1.3.0 · jcodemunch-mcp ~1.108.x · graphify 0.9.124 · superpowers 7.0.2
> This line is generated from [`.github/dependency-versions.json`](.github/dependency-versions.json)
> (the machine-checkable source of truth, including each tool's repo coordinates).
> To bump a tested version, edit the manifest and run `npm run sync:versions` — don't edit the line by hand.

## Rig vs plain superpowers

[superpowers](https://github.com/obra/superpowers) provides the process
discipline: brainstorming, planning, TDD, verification, review. The process is
superpowers'; rig adds what process text alone can't reach:

| | plain superpowers | superpowers through rig |
| --- | --- | --- |
| **Enforcement** | Persuasive skill text the agent can rationalize around | PreToolUse/PostToolUse hooks that programmatically block or advise (`.harness.yaml`) |
| **Subagents** | Every implementer and reviewer dispatched as a general-purpose agent; role and discipline ride inside the prompt | Typed agents in `.claude/agents/`: tool-scoped (reviewers carry no Edit/Write tools), enforcement rules in their system prompt, named in the UI, backstop-calibrated turn budgets with partial-status resumption, worktree-isolated implementers, and team-mode execution of independent plan tasks as parallel teammates when Claude Code's experimental agent-teams feature is detected (see [architecture.md "Subagent operations"](docs/architecture.md#subagent-operations)) |
| **Trajectory** | The skill chain ends at merge | Opt-in agent-loop trajectory: `loop-design` designs a layered signal stack, `gated-plan` orders the plan signal-stack-first with per-task gates, and `sdd+` executes it gate-by-gate, handing off to an always-on maintainer agent |

superpowers' scoped-execution skills drive rig's phase checks directly:
invoking `superpowers:test-driven-development` or `superpowers:executing-plans`
enters the `tdd+` phase, and `superpowers:subagent-driven-development` enters
`sdd+`, so scoped-run advice and the zero-defect downgrade apply without any
rig skill. Only those three are mapped; `brainstorming`, `writing-plans`,
`verification-before-completion`, `requesting-code-review` and
`systematic-debugging` leave the phase alone. The trade-off is that the phase
stays `tdd+` once entered, so in a plain-superpowers session the zero-defect
block stays an advisory for the rest of the session, including final
verification: failures still surface, they just do not halt. The typed-agent
gate sees superpowers SDD's general-purpose dispatches too; at the default
`advise` it repeats rarely (first occurrence, then every 10th), and
`typed_agent_enforcement: block` stops plain superpowers SDD from dispatching
general-purpose agents at all.

Rig also points the way to its own skills: after `superpowers:brainstorming` or
`superpowers:writing-plans` runs, the PostToolUse hook adds one line of
`additionalContext` (once per session) naming `loop-design` or
`gated-plan`/`sdd+` for the cases they fit. These are pointers, not phase
changes; `rules.workflow.skill_pointers` (`advise` | `silent`; `block` behaves as
`advise`) turns them off.

## Requirements

- [Claude Code](https://claude.ai/code) CLI
- Node.js 18+ (22.12+ recommended -- older versions print engine warnings on `npm install`, and the test suite does not start on Node 18)
- [superpowers](https://github.com/obra/superpowers) -- base skills framework (required; rig's skills wrap `superpowers:*` skills and its phase checks key off their names)
- [rtk](https://github.com/rtk-ai/rtk) -- token-optimized command proxy (strongly recommended; tool router redirects `grep`/`find`/`cat` through rtk when available)
- [jcodemunch](https://github.com/jgravelle/jcodemunch-mcp) -- indexed code search MCP server
  (strongly recommended; powers the scout agent and tool router fallback). Detected via PATH or,
  failing that, the MCP server command registered in Claude Code's own config (`claude mcp list`)
  -- wheel-URL `uvx --from` installs work out of the box.
- [graphify](https://github.com/Graphify-Labs/graphify) -- knowledge graph builder
  (recommended; auto-builds graphs at session start and provides god nodes,
  module communities, and dependency path queries that complement jcodemunch's
  symbol search)

## Token savings: what the evidence says

rig reports **tokens, not billed cost**: every `/savings` line says so. The
reason is that fewer tokens is not the same as a smaller bill or better
results, and published work on this class of tool agrees:

| Study | Finding relevant to rig |
| --- | --- |
| Weinberger & Hozez, *Token Reduction Is Not Cost Reduction*, arXiv:2607.12161 (2026) | Against an unmodified Claude Code baseline, the most aggressive tool-output compression cut delivered tokens by 38.4% but raised billed cost by 6.8%. Token reduction and cost reduction were weakly correlated (r = 0.15). Cache creation and reads dominate input cost. Aggressive compression lowered patch success on a SWE-bench Go subset. |
| Satish et al., *Beyond Token Savings: A Systematic Study of Context Compression in LLM Agents*, arXiv:2609.32961 (2026) | About 35k runs of 65 policies: saving tokens did not reliably reduce latency or estimated input cost. Rewriting history invalidates the cached prefix. On Terminal-Bench, 11 of 12 policies lost 5–13 points and runs took 1.2–1.8× as long. (Open-weight models, one harness, estimated cost.) |
| Lindenbauer et al., *The Complexity Trap*, arXiv:2508.21433 (NeurIPS 2025 DL4C workshop) | Simply masking old observations matched LLM summarization on SWE-bench Verified at lower cost. Summarization produced longer trajectories (e.g. 52 vs 44 turns), offsetting its savings. |

The common thread: with prompt caching, most input spend is cache reads, so
fewer tokens does not reliably mean a smaller bill. None of these studies names
Headroom or rtk; they measure this class of tool (tool-output compression is
rtk's layer as much as anyone's). Our reading is mostly from the abstracts, and
one study uses open-weight models with estimated cost, so treat them as
evidence about the class, not as findings about any one tool.

That includes rtk and jcodemunch, which rig keeps. rig's tool-layer replay
benchmark (PR #298) found rtk saves about 12% of capped context on simple
commands, with a median per-command ratio of 1.00, so the headline numbers
`/savings` prints are an upper bound on what you will notice.

**Why Headroom specifically is deprecated.** Headroom keeps working on its own
as a proxy; rig only detects it and echoes its stats. It rewrites earlier
context, which is the mechanism the studies above tie to prompt-cache
invalidation. And keeping the integration current is costly (the manifest notes
and the watch workflows track every release) for one line in `/savings`. In
this release session start prints a `[DEPRECATED]` line when Headroom is
detected, the `/savings` headroom line says `integration deprecated`, and the
manifest entry is gone (so Headroom no longer appears in the "Tested against"
line). The integration is removed in the next major release.

**One conflict to keep avoiding:** `headroom wrap claude` can install rtk's own
*global* Bash-rewriting PreToolUse hook (when run with `--rtk` or `HEADROOM_RTK=1`),
stacking a second rewriter on rig's project-level routing. Plain `wrap claude`
does not enable rtk by default — but if you opt in, rig's session-start warns
when the redundant global hook is present (remove with `rtk init --uninstall -g`).

```
[rig] Session Savings
  rtk: 1.2M saved (42 calls, +340K this session, tokens, not billed cost)
  jcodemunch: 85K saved (23 queries, 150M total all-time, tokens, not billed cost)
  headroom: 40K saved (context layer — 42 requests, 40% compression, 78% cache hits; not summed with tool-layer savings; integration deprecated, tokens, not billed cost)
  graphify: 913 nodes, 1349 edges, 62 communities (100% EXTRACTED, 0% INFERRED, 0% AMBIGUOUS)
  superpowers: installed (v7.0.0)
```

The headroom line appears only when Headroom is detected. Tool and context
layers overlap at the rtk boundary, so rig reports them side by side and never
adds them together.

## Quick start

```bash
# Clone and build
git clone https://github.com/franklywatson/claude-rig.git
cd claude-rig
npm install
npm run build

# Link globally so `rig init` works anywhere
npm link

# Initialize in your project
cd /path/to/your/project
rig init

# Optional: pre-authorize common tools to reduce permission prompts (see below)
rig init --broad-permissions

# Verify installation (in a Claude Code session)
/verify-harness
```

The `init` command generates hooks, skills, agents, config, and permissions into your
project's `.claude/` directory. Hook commands use `${CLAUDE_PROJECT_DIR}` for portability
across machines.

### Permissions

By default `rig init` only adds the secret-file **deny** list (`**/secrets/**`,
`**/credentials/**`, `**/*.pem`, `**/*.key` for Read and Edit — Claude Code
treats `Edit(path)` as the umbrella rule covering all file-editing tools,
including Write, so no separate `Write(path)` entry is needed). No allow
entries are written — you control your own approval level.

Versions before 0.7.2 also wrote redundant `Write(**/...)` deny entries, which
Claude Code now flags at startup ("is not matched by file permission checks —
only Edit(path) rules are"). Re-running `rig init` (no `--force` required)
strips those stale entries from an existing `.claude/settings.json`.

Use `--broad-permissions` to pre-authorize common tools and reduce repeated prompts:

```bash
rig init --broad-permissions
```

This adds to `permissions.allow`: MCP tools (`mcp__jcodemunch__*`, `mcp__graphify__*`),
session cache reads (`Bash(cat /tmp/rig-session-*)` etc.), `Bash(npx:*)`,
`Bash(rtk:*)` (when rtk detected), and broad bash read-ops (`Bash(ls:*)`,
`Bash(cat:*)`, `Bash(grep:*)`, `Bash(find:*)`, `Bash(which:*)`, `Bash(node:*)`,
`Bash(npm:*)`).

**Why broad bash permissions?** Claude Code's system prompt requires agents to use
absolute paths unconditionally. Each new absolute path triggers a
permission prompt unless the command pattern is pre-authorized. `--broad-permissions`
pre-authorizes common read-only operations so agents can explore the codebase without
constant approval dialogs.

Existing user permissions are preserved on re-init. Entries are deduplicated automatically.
The deny list is always applied regardless of the flag.

## Architecture

```
+---------------------------------------------------+
|                    Claude Code                    |
+------------+------------+-------------------------+
| PreToolUse | PostToolUse| Session Start           |
| Hook       | Hook       | Hook                    |
| (router)   | (enforce)  | (auto-index)            |
+------------+------------+-------------------------+
|               Skill Chain Pipeline                |
|  loop-design -> gated-plan -> sdd+ (+ savings)    |
|  superpowers TDD / executing-plans map to tdd+    |
+---------------------------------------------------+
|                    Scout Agent                    |
|     (CodebaseMap + GraphContext + cross-repo)     |
+---------------------------------------------------+
|               .harness.yaml config                |
+---------------------------------------------------+
```

Four layers, one config file. See [docs/architecture.md](docs/architecture.md) for the full design.

## Configuration

Rig uses `.harness.yaml` in your project root:

```yaml
rules:
  stale_tests:
    enforcement: advise        # block | advise | silent
    grace_period: 0
  test_scope:
    enforcement: advise
    allowed_unscoped: [vitest watch, jest --watch]
  constitutional:
    no_mocks: advise
    evidence_only: block
  zero_defect:
    tolerance: strict
    unrelated_errors: block      # silent|advise|block — how to handle pre-existing failures
  tool_routing:
    native_read: advise        # advise jcodemunch for Read on code files
    native_grep: advise        # advise jcodemunch for Grep
    native_glob: advise        # advise jcodemunch for Glob on code patterns
    rtk_cat_code: block        # block rtk read/smart on code files
    jcodemunch_divert: advise  # advise | block | silent — divert high-value Bash shapes (big cat, identifier grep) to jcodemunch instead of rtk
  workflow:
    branch_discipline: advise  # block | advise | silent — git commit/push on a protected branch
    protected_branches: [master, main]
    isolation_strategy: auto   # auto | branch | worktree — auto picks worktree when the tree is dirty
    team_execution: offer      # offer | auto | never — parallel teammates for independent tasks (needs experimental agent-teams)
    typed_agent_enforcement: advise  # block | advise | silent — during sdd+/review+, steer general-purpose dispatches to typed agents
    skill_pointers: advise     # advise | silent — one-line pointers to loop-design / gated-plan after superpowers brainstorming / writing-plans (block behaves as advise)
```

Each enforcement rule can be `block` (hook exits nonzero), `advise` (advisory
emitted to the agent as `additionalContext`), or `silent` (logs only). Active
enforcement rules are emitted at session start and referenced dynamically by
skill templates -- set `no_mocks: silent` to disable no-mock enforcement
entirely.

An optional `.harness.yaml.local` sits on top of `.harness.yaml`: same
format, merged over it, gitignored by `rig init` -- machine-local levels
without touching the shared config.

## Skill chain

| Skill | Use when | Wraps |
| ----- | -------- | ----- |
| `loop-design` | Designing a system that runs without a person driving it: scheduled or headless jobs, third-party APIs, model components, months-long operation. Adds a signal-stack design and an optional maintainer agent. Not for libraries, one-off scripts, UI apps or ordinary feature work (use `superpowers:brainstorming`) | `superpowers:brainstorming` |
| `gated-plan` | Writing a plan that subagents will execute, especially with independent tasks, or after a `loop-design` design. Each task names a gating signal and `Depends on:` edges. Not for small or inline plans (use `superpowers:writing-plans`) | `superpowers:writing-plans` |
| `sdd+` | Executing a gated plan with 3+ tasks via typed agents (implementer -> spec-reviewer -> code-reviewer); runs independent tasks in parallel when agent-teams is on; wrap-up runs every signal-stack layer's signal and the full suite. Not for small or tightly coupled plans (use `superpowers:executing-plans`) | `superpowers:subagent-driven-development` |
| `savings` | Session token savings report | -- |

**Aliases and deprecations (release N).** `brain+` and `plan+` are alias stubs
that point to `loop-design` and `gated-plan`. Five skills are deprecated and
removed in the next major release; use the superpowers skill directly (rig's
hooks still apply):

| Deprecated | Use instead |
| ---------- | ----------- |
| `tdd+` | `superpowers:test-driven-development` |
| `verify+` | `superpowers:verification-before-completion` (the per-layer signal check now lives in `sdd+`'s wrap-up) |
| `review+` | `superpowers:requesting-code-review` |
| `debug+` | `superpowers:systematic-debugging` |
| `investigate` | `superpowers:systematic-debugging` |

The old names keep working in the phase tracker permanently, so projects that
never re-run `rig init` keep their phases. `verify+` still requires a prior
`tdd+` or `sdd+` visit; every other transition is free, and no hook blocks an
out-of-order skill invocation. See
[docs/architecture.md](docs/architecture.md#layer-3-skill-chain-pipeline).

## What gets installed

```
.claude/
  settings.json          # Hook registrations + permissions
  hooks/
    scripts/
      pre-tool-use.ts    # Tool router
      post-tool-use.ts   # Enforcement pipeline
      session-start.ts   # Auto-indexing
  .rig-installed.json    # sha256 of every file rig wrote (replace vs back up)
  skills/
    loop-design/         # loop-design skill
      references/
        agent-loops.md   # Signal-stack / maintainer-loop design vocabulary
    gated-plan/          # gated-plan skill
      references/
        agent-loops.md   # Same reference, installed for gated-plan
    sdd-plus/            # sdd+ skill (typed subagent execution)
    brain-plus/          # alias stub -> loop-design (removed next major)
    plan-plus/           # alias stub -> gated-plan (removed next major)
    tdd-plus/            # deprecated, removed next major
    verify-plus/         # deprecated, removed next major
    review-plus/         # deprecated, removed next major
    debug-plus/          # deprecated, removed next major
    investigate/         # deprecated, removed next major
    verify-harness/      # Installation verifier
    savings/             # Session savings report
  agents/
    scout.md             # Cross-repo scout agent
    code-reviewer.md     # Typed code-quality reviewer (read-only)
    spec-reviewer.md     # Typed spec-compliance reviewer (read-only)
    implementer.md       # Typed task implementer
.harness.yaml            # Enforcement configuration (project root)
```

`rig init` records a hash of every file it writes in `.claude/.rig-installed.json`.
On re-init, a file unchanged since install is replaced silently; a file you
edited (or one installed before the record existed) is first renamed to
`<file>.rig-backup` (then `.rig-backup.1`, `.2`, ...) and reported. Customized
skills are never lost.

## Development

```bash
npm install
npm test         # vitest, 1100+ tests (deterministic, model-independent)
npm run build    # TypeScript compile
npm run lint     # type-check only
npm run eval     # behavioral evals — live claude -p runs (see below)
npm run sync:versions  # regenerate README "Tested against" line from .github/dependency-versions.json
```

### Dependency automation

rig's own panel-tool dependencies (rtk, jcodemunch, graphify,
superpowers) are watched by two [GitHub Agentic
Workflows](https://github.github.com/gh-aw/) (gh-aw):
`dependency-watch` (weekly — probes upstream releases against the
[version manifest](.github/dependency-versions.json) and files structured
integration-analysis issues) and `vuln-watch` (weekly — escalates
Dependabot alerts whose fix needs judgment). A daily sweep,
`dependency-autoimplement`, then turns those issues into PRs
automatically through gh-aw's validated safe-outputs pipeline —
supersession-aware, suite-gated, at most two PRs per run — with
`deps-conflict-settle` (deterministic, no AI) keeping concurrent dep PRs
mergeable. Humans keep the one gate that matters: PR merge.
(`/implement` on an issue remains as the manual override.)

npm vulnerabilities are layered on top: Dependabot
(`.github/dependabot.yml`) opens routine bump PRs itself, and `vuln-watch`
(weekly) escalates only the gap — open Dependabot alerts whose fix needs
judgment beyond a rule-based bump (breaking majors, package replacements)
become `security-update` issues that the daily sweep fixes automatically
(`/implement` remains the manual override).
See [docs/dependency-watch.md](docs/dependency-watch.md) for the design
and the runbook.

### Behavioral evals

`npm test` is deterministic and never runs through a model, so it can't see
model-driven behavior change. The `evals/` harness drives the real skill chain
through a real model (`claude -p`) and asserts on observable behavior with
model-robust invariants — the **L2 evaluation instrument** for rig's own skills.
Run it locally before releases and after a model change; running it under two
models and diffing the reports is the drift check. Not part of `npm test`, not a
CI gate (the nightly lane is operator-gated). See
[evals/README.md](evals/README.md) and
[docs/architecture.md](docs/architecture.md#behavioral-eval-harness-evals).

### Releasing

Releases are automated with
[release-please](https://github.com/googleapis/release-please) -- you don't cut
them by hand. Merge feature PRs with
[conventional commit](https://www.conventionalcommits.org) messages (`feat:`,
`fix:`, `feat!`/`BREAKING CHANGE:`) and release-please keeps a release PR open
that bumps `package.json` and `package-lock.json`. Merging that release PR tags
`vX.Y.Z` and publishes the GitHub Release with generated notes. There is no
in-repo `CHANGELOG.md` (`skip-changelog`); the notes live on the Release page.

The workflow (`.github/workflows/release.yml`) runs on every push to `master`.
A release PR appears only once a releasable commit (`feat:` or `fix:`) lands
after the latest tag -- `chore:`/`ci:`/`docs:` commits alone do not trigger one.

## Dogfooding

Rig uses itself during development. After building, run `rig init` in this repo to install hooks, skills, and agents into the local `.claude/` directory:

```bash
npm run build && npm link
rig init
```

This wires the same guardrails that rig installs for consumers — the tool router
intercepts shell commands, the enforcement pipeline runs after edits, and
`/savings` reports token usage for the session.

## Loop-centric development

Beyond shipping features, rig can steer a project toward a **self-assembling,
self-maintaining trajectory**: design a layered signal stack with `loop-design`,
order the plan signal-stack-first in `gated-plan`, execute gate-by-gate with `sdd+`,
and hand the finished system to an always-on maintainer agent. Strictly opt-in
— `loop-design` only offers it when the project fits. See
[docs/agent-loops.md](docs/agent-loops.md) for the full model.

## Extending rig

Rig is designed to be extended. Add custom enforcement checks (secrets scanning,
version pinning, log level enforcement), new skills, or additional config rules.
See [docs/extending.md](docs/extending.md) for patterns and examples.

You can wrap [superpowers](https://github.com/obra/superpowers) skills
with project-specific enforcement of your own -- threat modeling in brainstorming,
compliance in planning, latency budgets in TDD, security checklists in review.
See [docs/skill-wrapping.md](docs/skill-wrapping.md) for the wrapping pattern
and domain-specific scenarios.

## Related projects

- [agentic-patterns](https://github.com/franklywatson/agentic-patterns) -- Pattern library (L0-L4) that guided this system's design
- [superpowers](https://github.com/obra/superpowers) -- Base skills framework that the skill chain wraps
- [rtk](https://github.com/rtk-ai/rtk) -- CLI proxy that reduces LLM token consumption by 60-90% on common dev commands
- [graphify](https://github.com/Graphify-Labs/graphify) -- Knowledge graph builder for relationship-aware code exploration

## License

MIT
