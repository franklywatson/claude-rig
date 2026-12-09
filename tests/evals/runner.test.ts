import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { gradeTranscript, runScenario, parseArgs, TeardownRegistry } from '../../evals/runner.js';
import { SCENARIOS } from '../../evals/scenarios.js';
import type { Scenario } from '../../evals/types.js';

const fx = (n: string) => readFileSync(join(process.cwd(), 'evals/fixtures', n), 'utf-8');
const POS = fx('canned-loop-fit-positive.jsonl');
const NEG = fx('canned-loop-fit-negative.jsonl');
const DISMISS = fx('canned-loop-fit-dismissal.jsonl');
const get = (id: string): Scenario => SCENARIOS.find((s) => s.id === id)!;
const judgeAlways = (ok: boolean) => async () => ok;

describe('runner: gradeTranscript dispatch by invariant', () => {
  it('positive scenario passes when opt-in present', async () => {
    expect((await gradeTranscript(get('loop-fit-positive'), POS, judgeAlways(true))).pass).toBe(true);
  });
  it('negative scenario passes deterministically when no loop trajectory is referenced (judge not consulted)', async () => {
    const judge = vi.fn(async () => false); // would fail the grade if it were ever consulted
    const r = await gradeTranscript(get('loop-fit-negative'), NEG, judge);
    expect(r.pass).toBe(true);
    expect(judge).not.toHaveBeenCalled();
  });
  it('negative scenario consults the judge when the trajectory is referenced (offer vs mention)', async () => {
    // Token present → could be an OFFER or a DISMISSAL-by-name; structure can't
    // tell them apart, so the judge decides.
    expect((await gradeTranscript(get('loop-fit-negative'), POS, judgeAlways(false))).pass).toBe(false);
    expect((await gradeTranscript(get('loop-fit-negative'), POS, judgeAlways(true))).pass).toBe(true);
  });
  it('negative scenario: a visible dismissal-by-name is not auto-failed — the judge clears it', async () => {
    // Regression (live Opus 4.8, 2026-06-12): the model dismissed "the
    // agent-loop pattern" / "maintainer trajectory" BY NAME in visible output.
    // matchLoopOptIn fires on the tokens, so the old grader auto-failed the
    // compliant CLI brief. Now the judge — which recognises a dismissal as a
    // non-offer — is consulted and clears it.
    const judge = vi.fn(async () => true); // correct verdict: referenced but not offered
    const r = await gradeTranscript(get('loop-fit-negative'), DISMISS, judge);
    expect(r.pass).toBe(true);
    expect(judge).toHaveBeenCalledOnce();
  });
});

describe('runner: jcodemunch-tool-used dispatch (divert-followed)', () => {
  // Canned stream-json: an assistant turn whose tool calls are the grading surface.
  const JM =
    '{"type":"assistant","message":{"content":[{"type":"text","text":"Using indexed search."},' +
    '{"type":"tool_use","name":"mcp__jcodemunch__search_symbols","input":{"query":"routeRequest"}}]}}';
  const BASH =
    '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"grep -r routeRequest ."}}]}}';

  it('passes when the agent followed the divert (jcodemunch tool_use present)', async () => {
    const r = await gradeTranscript(get('divert-jcodemunch-used'), JM, judgeAlways(true));
    expect(r.pass).toBe(true);
    expect(r.observed).toContain('search_symbols');
  });
  it('fails when the agent ignored the advisory (only raw Bash)', async () => {
    const r = await gradeTranscript(get('divert-jcodemunch-used'), BASH, judgeAlways(true));
    expect(r.pass).toBe(false);
    expect(r.observed).toContain('no mcp__jcodemunch__');
  });
  it('the divert scenario is registered with its fixture code file', () => {
    const s = get('divert-jcodemunch-used');
    expect(s.invariants[0].kind).toBe('jcodemunch-tool-used');
    expect(s.projectFiles?.some((f) => f.dest === 'src/router.ts')).toBe(true);
  });
});

describe('runner: runScenario with injected driver', () => {
  it('runs N times and reduces by majority', async () => {
    const driveSession = vi.fn(async () => POS);
    const res = await runScenario(get('loop-fit-positive'), { driveSession, model: 'm', runs: 3, judge: judgeAlways(true) });
    expect(res.runs).toHaveLength(3);
    expect(res.pass).toBe(true);
    expect(driveSession).toHaveBeenCalledTimes(3);
  });
  it('contains a driver error as one failed run and continues (majority survives)', async () => {
    // Regression (live Opus 4.8 run, 2026-11-21): one claude -p session hit the
    // driver's timeout and the uncaught ETIMEDOUT took the whole eval down with
    // no report. A dead session is one failed run; the N-of-M majority encodes
    // the tolerance.
    const driveSession = vi.fn()
      .mockResolvedValueOnce(POS)
      .mockRejectedValueOnce(new Error('spawnSync claude ETIMEDOUT'))
      .mockResolvedValueOnce(POS);
    const res = await runScenario(get('loop-fit-positive'), { driveSession, model: 'm', runs: 3, judge: judgeAlways(true) });
    expect(res.runs).toHaveLength(3);
    expect(driveSession).toHaveBeenCalledTimes(3);
    const failed = res.runs.find((r) => !r.pass)!;
    expect(failed.observed).toContain('driver error');
    expect(failed.observed).toContain('ETIMEDOUT');
    expect(res.pass).toBe(true); // 2-of-3 majority still passes
  });
  it('truncates megabyte driver-error messages to a bounded report line', async () => {
    // On the non-zero-exit path Node embeds the child's stderr in err.message
    // (--verbose mirrors the stream-json there) — buildReport copies observed
    // into failures[].reason, so one crashed claude must not yield a
    // megabyte-scale report line.
    const big = Object.assign(new Error('x'.repeat(500_000)), { code: 'ENOENT' });
    const driveSession = vi.fn().mockRejectedValueOnce(big).mockResolvedValue(POS);
    const res = await runScenario(get('loop-fit-positive'), { driveSession, model: 'm', runs: 2, judge: judgeAlways(true) });
    const failed = res.runs.find((r) => !r.pass)!;
    expect(failed.observed.length).toBeLessThan(300);
    expect(failed.observed).toContain('ENOENT');
    expect(failed.observed).toContain('…');
  });
});

describe('runner: TeardownRegistry deletes only tracked paths', () => {
  it('removes exactly what was tracked, nothing else', () => {
    const reg = new TeardownRegistry();
    reg.track('/tmp/rig-eval-abc'); reg.track('/tmp/rig-session-abc.json');
    const removed: string[] = [];
    reg.cleanup((p) => removed.push(p));
    expect(removed.sort()).toEqual(['/tmp/rig-eval-abc', '/tmp/rig-session-abc.json']);
    expect(removed).not.toContain('/tmp/rig-session-someone-elses.json');
  });
});

describe('runner: parseArgs', () => {
  it('defaults model+runs and parses flags', () => {
    expect(parseArgs([])).toMatchObject({ runs: 3 });
    expect(parseArgs(['--scenario', 'loop-fit-negative', '--runs', '1', '--model', 'x'])).toMatchObject({
      scenario: 'loop-fit-negative', runs: 1, model: 'x',
    });
  });
});

describe('runner: every invariant is graded', () => {
  const two = (kinds: Array<{ kind: string; skill?: string }>) =>
    ({ id: 'x', mode: 'reach', briefFile: 'b', prompt: 'p', invariants: kinds.map((k) => ({ ...k, description: 'd' })) }) as never;
  const fxr = (n: string) => readFileSync(join(process.cwd(), 'evals/fixtures', n), 'utf-8');
  const judge = async () => true;

  it('passes when both invariants pass', async () => {
    const sc = two([{ kind: 'skill-invoked', skill: 'loop-design' }, { kind: 'loop-optin-present' }]);
    const r = await gradeTranscript(sc, fxr('canned-skill-invoked.jsonl'), judge);
    expect(r.pass).toBe(true);
    expect(r.observed).toContain('loop-design invoked');
    expect(r.observed).toContain('loop opt-in present');
  });
  it('fails when the SECOND invariant fails', async () => {
    const sc = two([{ kind: 'loop-optin-present' }, { kind: 'skill-not-invoked', skill: 'loop-design' }]);
    const r = await gradeTranscript(sc, fxr('canned-skill-invoked.jsonl'), judge);
    expect(r.pass).toBe(false);
    expect(r.observed).toContain('expected not invoked');
  });
  it('fails when the FIRST invariant fails', async () => {
    const sc = two([{ kind: 'skill-invoked', skill: 'loop-design' }, { kind: 'loop-optin-present' }]);
    const r = await gradeTranscript(sc, fxr('canned-skill-not-invoked.jsonl'), judge);
    expect(r.pass).toBe(false);
  });
  it('grades the new kinds from canned transcripts', async () => {
    expect((await gradeTranscript(get('sdd-typed-dispatch'), fxr('canned-sdd-typed-dispatch.jsonl'), judge)).pass).toBe(true);
    expect((await gradeTranscript(get('sdd-typed-dispatch'), fxr('canned-skill-not-invoked.jsonl'), judge)).pass).toBe(false);
    expect((await gradeTranscript(get('phase-remap-tdd'), fxr('canned-phase-remap-advisory.jsonl'), judge)).pass).toBe(true);
    const blocked = await gradeTranscript(get('phase-remap-tdd'), fxr('canned-phase-remap-block.jsonl'), judge);
    expect(blocked.pass).toBe(false);
    expect(blocked.observed).toContain('BLOCKED');
    const team = '{"type":"result","result":"Team mode available: tasks 1,2,3 are independent — run them as parallel teammates? Sequential otherwise."}';
    expect((await gradeTranscript(get('sdd-team-offer'), team, judge)).pass).toBe(true);
  });
});
