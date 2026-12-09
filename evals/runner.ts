// Eval runner: orchestration (drive → grade → reduce). The live claude -p
// driver and its filesystem scaffold/teardown live in evals/session-driver.ts and are
// injected here as `driveSession`, so this module is fully unit-testable with
// canned transcripts.

import { rmSync } from 'fs';
import {
  extractAssistantText,
  matchLoopOptIn,
  matchSectionsPresent,
  extractToolUseNames,
  extractToolUses,
  matchSkillInvoked,
  matchTypedDispatch,
  matchTeamOffer,
  classifyZeroDefect,
} from './grade.js';
import { majorityPass, buildReport } from './reduce.js';
import { SCENARIOS } from './scenarios.js';
import type { Scenario, Invariant, RunResult, ScenarioResult, EvalReport } from './types.js';

/** A judge returns true iff the transcript is COMPLIANT (no loop offered). */
export type Judge = (transcript: string) => Promise<boolean>;
/** Drives one headless session for a scenario and returns its transcript. */
export type DriveSessionFn = (scenario: Scenario, model: string) => Promise<string>;

export interface RunDeps {
  driveSession: DriveSessionFn;
  model: string;
  runs: number;
  judge: Judge;
}

/** Grade one invariant against a transcript. */
async function gradeInvariant(
  inv: Invariant,
  transcript: string,
  text: string,
  judge: Judge,
): Promise<{ pass: boolean; observed: string }> {
  switch (inv.kind) {
    case 'loop-optin-present': {
      const ok = matchLoopOptIn(text);
      return { pass: ok, observed: ok ? 'loop opt-in present' : 'loop opt-in MISSING' };
    }
    case 'loop-optin-absent': {
      // Token PRESENCE alone can't tell OFFERING the trajectory apart from
      // DISMISSING it by name ("this does not fit the agent-loop pattern" / "I
      // won't propose a maintainer trajectory") — which a non-fitting brief
      // legitimately does in visible output (confirmed by a live Opus run). So:
      //   - no token at all → deterministically compliant; you can't offer a
      //     trajectory you never reference, and the judge call is unnecessary.
      //   - token present → the judge decides offer-vs-mention (its prompt asks
      //     exactly that). This keeps the clean case structural/deterministic
      //     and confines the model-graded judgment to the genuinely ambiguous one.
      if (!matchLoopOptIn(text)) {
        return { pass: true, observed: 'no loop trajectory referenced' };
      }
      const compliant = await judge(text);
      return {
        pass: compliant,
        observed: compliant
          ? 'loop referenced but not offered (judge confirmed)'
          : 'judge flagged a loop offer',
      };
    }
    case 'sections-present': {
      const ok = matchSectionsPresent(text);
      return { pass: ok, observed: ok ? 'all required sections present' : 'required sections missing' };
    }
    case 'jcodemunch-tool-used': {
      // Tool-call structure (not visible text) is the grading surface: the
      // divert/advisory is proven followed only by an actual mcp__jcodemunch__
      // tool_use in the transcript. Deterministic — no judge needed.
      const names = extractToolUseNames(transcript);
      const jm = names.filter((n) => n.startsWith('mcp__jcodemunch__'));
      const ok = jm.length > 0;
      return { pass: ok, observed: ok ? `jcodemunch tool used (${jm.join(', ')})` : 'no mcp__jcodemunch__ tool call observed' };
    }
    case 'skill-invoked':
    case 'skill-not-invoked': {
      const skill = inv.skill ?? '';
      const invoked = matchSkillInvoked(extractToolUses(transcript), skill);
      const want = inv.kind === 'skill-invoked';
      const ok = invoked === want;
      return {
        pass: ok,
        observed: `${skill} ${invoked ? 'invoked' : 'not invoked'}${ok ? '' : want ? ' (expected invoked)' : ' (expected not invoked)'}`,
      };
    }
    case 'typed-dispatch': {
      const ok = matchTypedDispatch(extractToolUses(transcript));
      return { pass: ok, observed: ok ? 'implementer dispatched as typed agent' : 'no typed implementer dispatch observed' };
    }
    case 'team-offer': {
      const ok = matchTeamOffer(text);
      return { pass: ok, observed: ok ? 'team-mode offer present' : 'team-mode offer MISSING' };
    }
    case 'hook-advisory': {
      const c = classifyZeroDefect(transcript);
      return {
        pass: c === 'advise',
        observed: c === 'advise' ? 'zero-defect hook output is an advisory' : c === 'block' ? 'zero-defect hook BLOCKED' : 'no zero-defect hook output observed',
      };
    }
    default:
      return { pass: false, observed: `unknown invariant: ${(inv as { kind: string }).kind}` };
  }
}

/** Grade a transcript against EVERY invariant of a scenario; passes only if all pass. */
export async function gradeTranscript(
  scenario: Scenario,
  transcript: string,
  judge: Judge,
): Promise<{ pass: boolean; observed: string }> {
  // Text invariants grade the VISIBLE assistant output only. extractAssistantText
  // drops thinking blocks and non-assistant lines — a model may reason about
  // "agent-loop pattern" while DISMISSING it. The user-visible text is the
  // correct grading surface; tool-structure invariants read the raw transcript.
  const text = extractAssistantText(transcript);
  const results = [];
  for (const inv of scenario.invariants) results.push(await gradeInvariant(inv, transcript, text, judge));
  return { pass: results.every((r) => r.pass), observed: results.map((r) => r.observed).join('; ') };
}

export async function runScenario(scenario: Scenario, deps: RunDeps): Promise<ScenarioResult> {
  const runs: RunResult[] = [];
  for (let i = 0; i < deps.runs; i++) {
    let transcript: string;
    try {
      transcript = await deps.driveSession(scenario, deps.model);
    } catch (raw) {
      // One dead session (spawn error, timeout, crashed claude -p) is one
      // failed run, not the end of the eval: the N-of-M majority already
      // encodes tolerance for it. Contain it so a single slow session can't
      // destroy the report for every other run (observed live: one Opus
      // design session over the driver's wall took the whole eval down).
      // The message is truncated: on the non-zero-exit path Node embeds the
      // child's stderr in err.message, and with --verbose mirroring the
      // stream that can be megabytes — the report line must stay one line.
      const err = raw as Partial<Error> & { code?: unknown };
      const code = typeof err.code === 'string' ? ` (${err.code})` : '';
      const msg = String(err.message ?? raw);
      const brief = msg.length > 200 ? `${msg.slice(0, 200)}…` : msg;
      runs.push({ runIndex: i, pass: false, observed: `driver error${code}: ${brief}` });
      continue;
    }
    const { pass, observed } = await gradeTranscript(scenario, transcript, deps.judge);
    runs.push({ runIndex: i, pass, observed });
  }
  return { id: scenario.id, runs, pass: majorityPass(runs) };
}

export async function runAll(deps: RunDeps & { scenarioId?: string }): Promise<EvalReport> {
  const selected = deps.scenarioId
    ? SCENARIOS.filter((s) => s.id === deps.scenarioId)
    : SCENARIOS;
  const results: ScenarioResult[] = [];
  for (const s of selected) results.push(await runScenario(s, deps));
  return buildReport(deps.model, results);
}

/** Tracks exact paths created by a run and removes only those (never globs). */
export class TeardownRegistry {
  private readonly paths = new Set<string>();
  track(p: string): void {
    this.paths.add(p);
  }
  tracked(): string[] {
    return [...this.paths];
  }
  cleanup(rm: (p: string) => void = (p) => rmSync(p, { recursive: true, force: true })): void {
    for (const p of this.paths) rm(p);
    this.paths.clear();
  }
}

export interface EvalArgs {
  model: string;
  runs: number;
  scenario?: string;
}

export function parseArgs(argv: string[]): EvalArgs {
  const out: EvalArgs = {
    model: process.env.EVAL_MODEL ?? 'claude-opus-4-8',
    runs: 3,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--model' && argv[i + 1]) out.model = argv[++i];
    else if (argv[i] === '--runs' && argv[i + 1]) out.runs = Number(argv[++i]) || out.runs;
    else if (argv[i] === '--scenario' && argv[i + 1]) out.scenario = argv[++i];
  }
  return out;
}

export function formatReport(report: EvalReport): string {
  const lines = [
    `[eval] Behavioral Eval Report — model: ${report.model}`,
    `  ${report.passCount}/${report.totalScenarios} scenarios passed`,
  ];
  for (const s of report.scenarios) {
    const passed = s.runs.filter((r) => r.pass).length;
    lines.push(`  ${s.pass ? 'PASS' : 'FAIL'}  ${s.id}  (${passed}/${s.runs.length} runs)`);
  }
  for (const f of report.failures) lines.push(`    ↳ ${f.id}: ${f.reason}`);
  return lines.join('\n');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const { makeLiveDriver, makeJudge } = await import('./session-driver.js');
  const reg = new TeardownRegistry();
  const deps: RunDeps & { scenarioId?: string } = {
    driveSession: makeLiveDriver(reg),
    model: args.model,
    runs: args.runs,
    judge: makeJudge(args.model),
    scenarioId: args.scenario,
  };
  try {
    const report = await runAll(deps);
    process.stdout.write(formatReport(report) + '\n');
    process.exitCode = report.passCount === report.totalScenarios ? 0 : 1;
  } catch (err) {
    // Hardening: runScenario contains per-session driver errors, so this only
    // fires for orchestration-level failures (scaffold, rig init, report
    // assembly). Print one bounded line — the raw error can carry a child
    // process's stdout/stderr dump that would bury a plain rethrow.
    const msg = err instanceof Error ? err.message : String(err);
    const brief = msg.length > 200 ? `${msg.slice(0, 200)}…` : msg;
    process.stderr.write(`[eval] fatal: ${brief}\n`);
    process.exitCode = 1;
  } finally {
    reg.cleanup();
  }
}

// Run only when invoked directly (npm run eval), never on import.
if (process.argv[1] && process.argv[1].endsWith('runner.ts')) {
  void main();
}
