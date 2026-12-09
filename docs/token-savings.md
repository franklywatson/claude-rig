# Token savings: what the evidence says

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
manifest entry is gone (so Headroom no longer appears in the README's
"Tested against" line). The integration is removed in the next major release.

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

## Related

- [README](../README.md) -- `/savings` and the panel tools
- [architecture.md](architecture.md) -- Headroom detection and the savings report (Supporting modules)
