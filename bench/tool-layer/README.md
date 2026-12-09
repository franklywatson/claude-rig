# Tool-layer replay benchmark

Measures what the tool layer (rtk today; jcodemunch and graphify next) saves
in the context the model actually sees, using real Claude Code transcripts and
no model spend. It answers "does rtk save context at the tool level?"
independently of superpowers or the skill chain.

```bash
npm run bench:jm                          # jcodemunch / graphify comparison (~25 min)
npm run bench:tools                       # rtk replay, full corpus (~15 min)
npm run bench:tools -- --limit 200        # quick sample
npm run bench:tools -- --reuse-records    # recompute coverage + overhead only
```

Output goes to `bench/tool-layer/results/` (gitignored: records hold commands
and paths from private repos). Only aggregate tables belong in commits or PRs.

## Method

1. **Corpus** (`corpus.ts`): every `*.jsonl` under `~/.claude/projects`,
   subagent transcripts included. Each `tool_use` is paired with its
   `tool_result`; leading `cd X &&` prefixes are peeled off and resolved
   against the recorded cwd.
2. **Safety allowlist** (`rtk-replay.ts`): only read-only shapes run:
   `grep rg cat head tail ls find wc tree` and `git status|log|diff|show|branch`,
   optionally piped or chained into read-only filters (`head tail grep wc sort
   uniq cut tr jq cat echo true`). Redirects, `$`/backtick expansion, groups,
   background jobs, `find -exec/-delete`, `tail -f` and git mutations are
   refused. Stdin is closed; each run has a 10 s timeout.
3. **Replay**: each unique (command, cwd) runs raw, then as `rtk rewrite`
   rewrites it (exit 0 or 3). Both run against today's checkout under a
   throwaway `HOME`, so rtk's own tracking DB is neither read nor polluted.
4. **Measure**: characters of stdout+stderr with ANSI stripped, capped at
   30,000 (Claude Code truncates Bash output near there), weighted by how often
   the command occurs in the corpus; tokens ≈ chars / 4.
5. **Coverage**: `rtk rewrite` (nothing executed) over *every* Bash call,
   split by rig's own `isCompoundCommand` — rig skips the rtk rewrite for
   compound commands.
6. **Overhead**: hook `additionalContext` from the transcripts — SessionStart
   context per session, and per-tool advisories attributed by source.

## Caveats

- Replays run against the repo as it is now, not as it was. "Drifted" counts
  replays more than 50% away from the recorded result; the faithful-subset
  table excludes them. Replays whose raw command now fails (deleted temp
  files, removed worktrees) are excluded.
- The replayed set is the read-only allowlist — not tests, builds or `gh`,
  where rtk also has filters. Treat extrapolation to all calls as rough.
- Fidelity: an equal exit status is the only automatic check. `rtk gain
  --recalls` (how often the agent re-fetches elided output) is the live signal.

## First results (2026-12-09, local corpus)

1,382 transcripts, 58,542 Bash calls; 2,668 replayable occurrences measured.

| | rig today (simple cmds) | rig skips (compound cmds) |
| --- | --- | --- |
| Share of all Bash calls rtk can rewrite | 5.9% | 38.9% |
| Context saved on replayed commands | 12.0% | 10.2% |
| Mean saving per replayed call | ~230 tok | ~120 tok |

- **rtk saves context, modestly and unevenly.** Median per-command ratio is
  1.00; the saving comes from a minority of large outputs (big `grep` and
  `git show` results cut from 30k chars to 2–8k). `cat` saves ~1–4%.
- **rig's compound guard forfeits most of rtk's reach.** `rtk rewrite`
  rewrites pipelines and `&&` chains segment by segment, but rig only
  rewrites non-compound commands — 5.9% of calls instead of up to 44.8%.
- **Hook overhead is the same order as the savings.** Per-tool advisories
  across the corpus: jcodemunch's own hint hook ~483k tok (1,580 injections,
  ~305 tok each), rig's stale-test warning ~171k tok (255 injections, ~670 tok
  each — the list grows across worktrees and scratch files), rig router ~8k,
  zero-defect ~6k. SessionStart context: ~1.4k tok per main session.

## jcodemunch and graphify (`run-jm.ts`)

Uses only repos jcodemunch has **already** indexed (nothing new is indexed;
jcodemunch may refresh stale entries of those indexes, as it does in normal
use), through a stdio MCP client (`mcp-client.ts`).

- **(a) Whole-file Read vs outline:** every corpus `Read` of a code file with
  no offset/limit, sized as Claude Code shows it (`cat -n` prefixes, 2,000
  lines × 2,000 chars) from the current file, against `get_file_outline`, and
  outline plus one median-sized symbol body (the usual follow-up
  `get_symbol_source`). Reads followed by an `Edit` of the same file in the
  same session are counted but excluded: Claude Code requires that Read.
- **(b) Identifier search:** `Grep` calls and Bash `grep`/`rg` that rig's
  divert heuristic scores as symbol searches, re-run as `grep -rnI` over the
  repo (capped at 30k chars), against `search_symbols`, `check_references`
  and `graphify explain` (repos with a `graphify-out/graph.json`).
- An empty outline or lookup comes back as a normal, non-error result (e.g.
  `{"symbols":[]}` for a file the index lacks); those are excluded, not
  counted as savings.

### Results (2026-12-09)

37 indexed repos; 5,608 Read calls, 1,408 whole-file code reads.

| | measured | result |
| --- | --- | --- |
| Files read whole that the repo's index holds | 55 of 316 | 83% missing from the index |
| Whole-file reads that preceded an Edit | 91 of 131 | not replaceable |
| Exploration reads: outline vs Read | 40 reads | −72% (outline + one symbol: −69%) |
| Identifier grep → `search_symbols` | 41 | −81% (median ratio 0.25) |
| Identifier grep → `check_references` | 20 | −62% |
| Identifier grep → `graphify explain` | 9 | −92% |

- **Per call, jcodemunch saves far more than rtk** (60–80% vs ~10%), but it
  applies to few calls: identifier searches are ~460 of 58k Bash+Grep calls,
  and most whole-file reads precede an edit.
- **Index coverage is the bottleneck.** Most files agents read whole were not
  in their repo's index (stale index, the per-folder file cap, or new files).
- `search_symbols` is fuzzy and nearly always returns something; a non-empty
  result is not proof it answered the question.
- **Fixed cost:** jcodemunch's `tools/list` is 102,820 chars (~26k tok) for
  89 tools. Claude Code defers MCP tool schemas when tool search is on, so
  this lands only when deferral is off; jcodemunch's own per-call hint hook
  cost ~483k tok across the corpus (see the rtk section).
