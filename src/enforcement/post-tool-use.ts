import { isAbsolute, relative, resolve, sep } from 'node:path';
import { FileTracker } from './file-tracker.js';
import { SessionCache } from '../session/cache.js';
import type { EnforcementViolation, HarnessConfig } from '../types.js';
import { checkStaleTests, staleSetKey } from './stale-test.js';
import { checkConstitutional } from './constitutional.js';
import { checkZeroDefect, hasTestFailure, clipDiagnostic, filterTestOutput, isNamedFailureLine } from './zero-defect.js';
import { checkCompoundTestFailure } from './compound-test.js';
import { isSingleTestCommand } from './test-command.js';
import {
  incrementMetric,
  captureExternalGraphifyStats,
  captureGraphifyStatsViaReport,
} from '../session/metrics.js';
import type { ExecFn } from '../session/metrics.js';
import { isInProject, type ExistsFn } from './project-scope.js';
import { isShellQuotablePath } from '../shell-path.js';

// Re-exported: the guard moved to src/shell-path.ts so lower layers can use it
// without importing the enforcement pipeline.
export { isShellQuotablePath };

/**
 * Extract a Bash command's output from the PostToolUse payload.
 *
 * Claude Code delivers command output in `tool_response` — either a plain
 * string or an object carrying `stdout`/`stderr` (joined here because test
 * runners routinely report failures on stderr). `tool_input.output` is kept
 * as a fallback for older harnesses and hand-built fixtures; it is never
 * populated by current Claude Code payloads.
 */
export function extractBashOutput(
  toolResponse: unknown,
  args: Record<string, unknown>,
): string | undefined {
  if (typeof toolResponse === 'string' && toolResponse.length > 0) {
    return toolResponse;
  }
  if (toolResponse && typeof toolResponse === 'object') {
    const response = toolResponse as Record<string, unknown>;
    const parts = [response.stdout, response.stderr].filter(
      (v): v is string => typeof v === 'string' && v.length > 0,
    );
    if (parts.length > 0) return parts.join('\n');
  }
  const legacy = args.output;
  return typeof legacy === 'string' && legacy.length > 0 ? legacy : undefined;
}

/**
 * PostToolUse hook handler. Composes all enforcement checks.
 * Returns null if all clean, or a combined violation whose level is derived
 * from the checks themselves (any block-level violation → 'block') — never
 * from message text, which can embed arbitrary tool output.
 *
 * `toolResponse` is the hook payload's `tool_response` field — the real
 * channel for command output (see extractBashOutput).
 */
export function handlePostToolUse(
  tool: string,
  args: Record<string, unknown>,
  tracker: FileTracker,
  cache: SessionCache,
  config: HarnessConfig,
  execFn?: ExecFn,
  toolResponse?: unknown,
  scope?: ProjectScope,
): EnforcementViolation | null {
  // Batch every cache mutation this invocation makes (turn counter,
  // edited-file sets, turn-stamped history, stale key, metric counters) into a
  // single session-cache file write instead of one write per setter.
  return cache.transaction(() =>
    runPostToolChecks(tool, args, tracker, cache, config, execFn, toolResponse, scope),
  );
}

/** Project-scope inputs for stale-test tracking; both default to the real environment. */
export interface ProjectScope {
  projectRoot?: string;
  exists?: ExistsFn;
}

/**
 * Re-read the live changed-files list (tracked changes vs HEAD plus untracked
 * files) so unrelated_errors classification sees edits made after session
 * start. Falls back to the stored snapshot when git is unavailable or fails.
 */
function refreshChangedFiles(cache: SessionCache, execFn?: ExecFn): string[] {
  const snapshot = cache.getChangedFiles();
  if (!execFn) return snapshot;
  try {
    const lines = (cmd: string) => execFn(cmd, { timeout: 5000 }).split('\n').map(l => l.trim()).filter(Boolean);
    const live = [...new Set([
      ...lines('git diff --name-only HEAD'),
      ...lines('git ls-files --others --exclude-standard'),
    ])];
    cache.setChangedFiles(live);
    return live;
  } catch {
    return snapshot;
  }
}

/** A failed Bash call carries its output in error. Only read session state here. */
export function handlePostToolUseFailure(
  tool: string,
  args: Record<string, unknown>,
  error: unknown,
  cache: SessionCache,
  config: HarnessConfig,
  execFn?: ExecFn,
): EnforcementViolation | null {
  if (tool !== 'Bash' || typeof error !== 'string' ||
      typeof args.command !== 'string') return null;
  if (!isSingleTestCommand(args.command)) return checkCompoundTestFailure(args.command, error, config);

  const changed = refreshChangedFiles(cache, execFn);
  const phase = cache.getCurrentPhase();
  const { diagnostics, context } = filterTestOutput(error, 'failure');
  const violation = checkZeroDefect(diagnostics.join('\n'), config, changed, phase, cache.getEditedFiles('test'));
  // A named but unrelated failure may intentionally be silent.
  if (diagnostics.some(isNamedFailureLine)) return violation;

  const strict = (config.rules.zero_defect?.tolerance ?? 'strict') === 'strict';
  const block = strict && !SCOPED_PHASES.includes(phase ?? '');
  const tail = context.map(line => line.trim()).filter(Boolean).slice(-5).map(clipDiagnostic);
  return {
    level: block ? 'block' : 'advise',
    message: [`${block ? '[BLOCK]' : '[ADVISE]'} ZERO-DEFECT: test command exited non-zero`, ...tail].join('\n'),
  };
}

function runPostToolChecks(
  tool: string,
  args: Record<string, unknown>,
  tracker: FileTracker,
  cache: SessionCache,
  config: HarnessConfig,
  execFn?: ExecFn,
  toolResponse?: unknown,
  scope?: ProjectScope,
): EnforcementViolation | null {
  const metric = incrementMetric(tool, args);
  if (metric) {
    cache.incrementMetricCounter(metric);
  }

  const violations: EnforcementViolation[] = [];

  // Track skill-chain phase transitions so other hooks (e.g. the PreToolUse
  // test-scope check) can read the current phase from the session cache.
  if (tool === 'Skill') {
    const phase = skillToPhase(args.skill);
    if (phase) {
      // Entering a scoped-execution phase from a different phase (or none)
      // starts a new feature: clear the edit history so test-scope
      // suggestions don't accumulate every file edited all session.
      // Re-entering the same phase keeps the in-progress feature's edits.
      if (SCOPED_PHASES.includes(phase) && cache.getCurrentPhase() !== phase) {
        cache.clearEditedFiles();
      }
      cache.setPhase(phase);
    }

    // Pointers from superpowers' planning skills to rig's opt-in skills.
    // Advisory only, once per skill per session; the phase is not touched.
    const pointerLevel = config.rules.workflow?.skill_pointers ?? 'advise';
    const pointerName = bareSkillName(args.skill);
    const pointer = pointerName ? SKILL_POINTERS[pointerName] : undefined;
    if (pointer && pointerLevel !== 'silent' && cache.shouldAdvise(`pointer:${pointerName}`, 1000)) {
      violations.push({ level: 'advise', message: pointer });
    }
  }

  // Track file edits
  if (tool === 'Edit' || tool === 'Write') {
    const filePath = args.file_path as string;

    // Cross-process turn model: hooks run as separate processes, so the
    // FileTracker arrives empty and its in-memory turn counter never
    // advances — which made the creation-turn exemption apply forever and
    // left the stale-test check dormant. A "turn" is one PostToolUse
    // Edit/Write invocation: the counter and the turn-stamped edit history
    // persist in the session cache. An empty tracker (the real hook case)
    // is hydrated from history; a tracker that already carries edits
    // (same-process reuse in unit tests) is left intact to avoid duplicates.
    const turn = cache.advanceEditTurn();
    if (tracker.getSourceEdits().length === 0 && tracker.getTestEdits().length === 0) {
      for (const edit of cache.getEditHistory()) {
        tracker.setTurn(edit.turn);
        tracker.recordEdit(edit.file);
      }
    }
    // Never rewind: a same-process tracker may have advanced its own turn
    // (nextTurn) past the cache counter; the effective turn is the max.
    tracker.setTurn(Math.max(turn, tracker.getTurn()));

    const root = scope?.projectRoot ?? process.cwd();
    // Only files inside the project (and outside nested worktrees) are tracked.
    if (filePath && isInProject(filePath, root, scope?.exists)) {
      tracker.recordEdit(filePath);

      // Persist to the session cache: hooks run as separate processes, so the
      // in-memory FileTracker resets between invocations. The cache is what
      // lets the PreToolUse test-scope check and the stale-test turn model
      // see prior edits.
      const category = tracker.classifyFile(filePath);
      if (category === 'source' || category === 'test') {
        cache.addEditedFile(filePath, category);
        cache.recordEditTurn(filePath, turn);
      }
    }

    if (filePath) {
      // Constitutional (not project-scoped: a mock in any edited stack test matters) check on edited test files. Edit delivers the inserted
      // text in `new_string`; Write delivers the full file body in `content`.
      // Read both or Write-created files skip the check entirely.
      const content = (args.content as string) ?? (args.new_string as string) ?? '';
      const constitutional = checkConstitutional(filePath, content, config);
      if (constitutional) violations.push(constitutional);
    }

    // Stale test check — gated on a change to the stale source-file set so an
    // unchanged (often growing) list is not re-emitted on every Edit/Write.
    // updateStaleKey runs on every Edit/Write to track transitions, including
    // the set clearing to empty (which resets the dedup so a later relapse
    // re-fires); checkStaleTests still returns null when nothing is stale.
    if (cache.updateStaleKey(staleSetKey(tracker, config))) {
      const stale = checkStaleTests(tracker, config);
      if (stale) violations.push(stale);
    }
  }

  // Zero-defect check on test command output
  if (tool === 'Bash' && typeof args.command === 'string') {
    const command = args.command;
    if (/vitest|jest|pytest|mocha/.test(command)) {
      const output = extractBashOutput(toolResponse, args);
      if (output) {
        const checked = isSingleTestCommand(command) ? filterTestOutput(output, 'success').diagnostics.join('\n') : output;
        // Only a failing run needs the live list; green runs make no git calls.
        const changedFiles = hasTestFailure(checked) ? refreshChangedFiles(cache, execFn) : cache.getChangedFiles();
        const zeroDefect = checkZeroDefect(
          checked,
          config,
          changedFiles,
          cache.getCurrentPhase(),
          cache.getEditedFiles('test'),
        );
        if (zeroDefect) violations.push(zeroDefect);
      }
    }
  }

  // Capture graphify stats for external directories accessed via jcodemunch
  // or built directly with `graphify update` in Bash
  const external = extractExternalDirectory(tool, args);
  if (external && execFn) {
    try {
      // The Bash trigger fires right after `graphify update` completed — read
      // the report directly instead of re-checking/re-building the graph.
      const stats = external.source === 'bash'
        ? captureGraphifyStatsViaReport(external.dir, execFn)
        : captureExternalGraphifyStats(external.dir, execFn);
      if (stats) {
        cache.setGraphifyStats(resolve(external.dir), stats);
      }
    } catch {
      // graphify not available — skip silently
    }
  }

  if (violations.length === 0) return null;

  // Combine violations: level is the max severity across the checks.
  return {
    level: violations.some(v => v.level === 'block') ? 'block' : 'advise',
    message: violations.map(v => v.message).join('\n\n---\n\n'),
  };
}

/** Phases whose entry resets the edited-file history (scoped test execution).
 * Mirrors SCOPED_PHASES in test-scope.ts — both must list the phases where
 * test runs are scoped to the current feature's edits. */
const SCOPED_PHASES = ['tdd+', 'sdd+'];

/** Skill-name → skill-chain phase. Keys cover the installed skill directory
 * names, the bare phase aliases, and superpowers' scoped-execution skills.
 * `investigate` is an alias for debug+.
 *
 * Only skills that scope test execution are mapped from superpowers
 * (test-driven-development, executing-plans -> tdd+; subagent-driven-development
 * -> sdd+). The phase is last-write-wins and superpowers hands off between
 * skills (brainstorming -> writing-plans -> ...), so mapping the hand-off skills
 * (brainstorming, writing-plans, verification, review, debugging) would clobber
 * the phase mid-flow and reset the edited-file history. Existing entries are
 * permanent: old names keep working.
 * Must stay in sync with PHASE_ORDER in src/skills/phase-tracker.ts — every
 * chain phase needs a reachable skill name here (enforced by a sync test). */
export const SKILL_PHASE_MAP: Record<string, string> = {
  'brain-plus': 'brain+',
  'plan-plus': 'plan+',
  'tdd-plus': 'tdd+',
  'sdd-plus': 'sdd+',
  'verify-plus': 'verify+',
  'review-plus': 'review+',
  'debug-plus': 'debug+',
  'investigate': 'debug+',
  'brain+': 'brain+',
  'plan+': 'plan+',
  'tdd+': 'tdd+',
  'sdd+': 'sdd+',
  'verify+': 'verify+',
  'review+': 'review+',
  'debug+': 'debug+',
  'test-driven-development': 'tdd+',
  'executing-plans': 'tdd+',
  'subagent-driven-development': 'sdd+',
  'loop-design': 'brain+',
  'gated-plan': 'plan+',
};

/** Advisory text shown once after a superpowers planning skill, keyed by
 * bare skill name. These point at rig skills; they never change the phase. */
const SKILL_POINTERS: Record<string, string> = {
  brainstorming:
    'If this system will run unattended (scheduled or headless, third-party APIs, model components, long-lived), the `loop-design` skill adds a signal-stack design; otherwise ignore this.',
  'writing-plans':
    'If this plan will be executed by subagents with independent tasks, the `gated-plan` skill adds the `Depends on:` contract team mode needs, and `sdd+` runs it with typed agents; otherwise ignore this.',
};

function bareSkillName(skill: unknown): string | null {
  return typeof skill === 'string' ? (skill.split(':').pop() ?? null) : null;
}

/** Map a Skill tool invocation's skill name to a chain phase, stripping any
 * plugin namespace prefix (`my-plugin:tdd-plus` → `tdd-plus`). */
function skillToPhase(skill: unknown): string | null {
  if (typeof skill !== 'string') return null;
  const bare = skill.split(':').pop() ?? '';
  return SKILL_PHASE_MAP[bare] ?? null;
}

const BASH_GRAPHIFY_UPDATE = /\bgraphify(?:y)?\s+update\s+(?:"([^"]+)"|'([^']+)'|(\S+))/;

/**
 * Extract an external (non-CWD) directory path from jcodemunch tool calls or
 * a Bash `graphify update <dir>` command. Returns null for CWD paths,
 * unrecognized tools, or a path that cannot be placed inside the
 * double-quoted capture commands ({@link isShellQuotablePath}). The source
 * distinguishes the just-built Bash case (read report directly) from MCP
 * indexing (may need a build first).
 */
function extractExternalDirectory(
  tool: string,
  args: Record<string, unknown>,
): { dir: string; source: 'mcp' | 'bash' } | null {
  let directory: unknown;
  let source: 'mcp' | 'bash' = 'mcp';

  if (tool === 'mcp__jcodemunch__index_folder') {
    directory = args.path ?? args.folder_path;
  } else if (tool === 'mcp__jcodemunch__resolve_repo') {
    directory = args.path;
  } else if (tool === 'Bash' && typeof args.command === 'string') {
    const match = args.command.match(BASH_GRAPHIFY_UPDATE);
    if (match) {
      directory = match[1] ?? match[2] ?? match[3];
      source = 'bash';
    }
  }

  if (!isShellQuotablePath(directory)) {
    if (directory !== undefined && process.env.RIG_DEBUG) {
      const shown = String(directory);
      console.error(
        `[rig] skipped graphify stats capture: directory is not shell-quotable: ${
          shown.length > 200 ? `${shown.slice(0, 200)}...` : shown
        }`,
      );
    }
    return null;
  }
  // Path-aware, not a string prefix: /work/proj-other is not inside /work/proj,
  // and a relative path resolves against cwd.
  // `..` must be a whole path segment: a directory literally named `..foo`
  // inside the project is still inside it.
  const rel = relative(process.cwd(), resolve(directory));
  const escapes = rel === '..' || rel.startsWith(`..${sep}`);
  if (rel === '' || (!escapes && !isAbsolute(rel))) return null;
  return { dir: directory, source };
}
