import { execFileSync, execSync } from 'node:child_process';
import { appendFileSync, statSync, existsSync } from 'node:fs';
import type { EnforcementViolation, HarnessConfig, RewriteResult } from '../types.js';
import { SessionCache, DIVERT_READVISE_PERIOD } from '../session/cache.js';
import { findMatchingRule, getDefaultRules } from './rules.js';
import { resolve } from './resolver.js';
import { scoreJcodemunchValue } from './jcodemunch-value.js';
import { tryPythonRewrite } from './python-rewrite.js';
import { isCompoundCommand } from './intent.js';
import { feedsProgram, makeBinaryOnPath, rewriteNeedsMissingBinary, type BinaryOnPathFn } from './rtk-guard.js';
import { checkTestScope } from '../enforcement/test-scope.js';
import { checkBranchDisciplineCommand } from './branch-discipline.js';
import { checkTypedAgentDispatch } from './typed-agent.js';
import type { ExecFn } from '../session/worktree.js';

export type ExecRewriteFn = (rtkPath: string, args: string[]) => { command: string; autoAllow: boolean } | null;
export type ExistsCheckFn = (path: string) => boolean;

export interface HookOptions {
  execRewrite?: ExecRewriteFn;
  existsCheck?: ExistsCheckFn;
  /** Injectable stat for the jcodemunch-divert file-size check (testability). */
  statCheck?: (p: string) => { size: number; isFile: boolean };
  /** Injectable exec for branch-discipline git probes (testability). */
  branchExec?: ExecFn;
  /** Injectable PATH lookup for rewrite targets such as `rtk rg` (testability). */
  binaryOnPath?: BinaryOnPathFn;
}

export type RawExecFileFn = (file: string, args: string[], opts: object) => string;

const RTK_DIAG_LOG = '/tmp/rig-rtk-rewrite-failures.log';

const defaultWriteDiag = (line: string): void => {
  try {
    appendFileSync(RTK_DIAG_LOG, line + '\n');
  } catch {
    // Best-effort diagnostics — never break the hook
  }
};

/**
 * Build the default ExecRewriteFn implementing rtk's rewrite exit-code
 * protocol (rtk src/hooks/rewrite_cmd.rs):
 *
 *   0 + stdout  rewrite, safe to auto-allow
 *   1           no RTK equivalent — pass through
 *   2           deny rule matched — pass through (never use stdout)
 *   3 + stdout  "Ask" verdict — rewrite valid, but must not be auto-allowed
 *
 * rig emits each rewrite as updatedInput. For exit 0 (Allow) it pairs
 * permissionDecision:"allow" (auto-approve). For exit 3 (Ask/Default) and for
 * python-env rewrites it emits updatedInput WITHOUT permissionDecision, so
 * Claude Code's own permission rules decide. For exit 3 that matches rtk's
 * own hook (process_claude_payload).
 * rtk 0.36+ maps unrated commands (notably all git commands) to Default→exit 3,
 * so exit-3 rewrites are common and must NOT be auto-allowed (rtk-ai/rtk#1155).
 * A probe on Claude Code 2.1.328 showed updatedInput is applied in default and
 * bypassPermissions modes alike (see docs/architecture.md, "rtk rewrite
 * diagnostics"); other permission modes were not tested.
 *
 * Anything outside the protocol — exit 3 without output, other exit codes,
 * signals, ENOENT — is appended as a JSON line to the diagnostic log so
 * silent fallthroughs become debuggable in the field. Set RIG_DEBUG to log
 * expected declines too. Null-fallthrough is unchanged.
 */
export function makeDefaultExecRewrite(
  writeDiag: (line: string) => void = defaultWriteDiag,
  rawExec: RawExecFileFn = execFileSync as unknown as RawExecFileFn,
): ExecRewriteFn {
  return (rtkPath: string, args: string[]) => {
    try {
      const result = rawExec(rtkPath, args, {
        encoding: 'utf-8',
        timeout: 5000,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const rewritten = result.trim();
      // Exit 0 (Allow): safe to auto-allow.
      return rewritten ? { command: rewritten, autoAllow: true } : null;
    } catch (err) {
      const e = err as { status?: number; signal?: string; code?: string; stdout?: unknown; stderr?: unknown };

      // Exit 3 = rtk's "Ask"/Default verdict: the rewrite is on stdout, but
      // it must NOT be auto-allowed (rtk 0.36+ maps unrated commands here;
      // security test rtk-ai/rtk#1155). Return the rewrite with autoAllow:false
      // so the hook emits updatedInput without permissionDecision (prompt).
      if (e?.status === 3) {
        const stdout =
          typeof e.stdout === 'string'
            ? e.stdout
            : Buffer.isBuffer(e.stdout)
              ? e.stdout.toString('utf-8')
              : '';
        const rewritten = stdout.trim();
        if (rewritten) return { command: rewritten, autoAllow: false };
        // Exit 3 without output violates the protocol — fall through to diag.
      }

      const expectedDecline = e?.status === 1 || e?.status === 2;
      if (!expectedDecline || process.env.RIG_DEBUG) {
        const stderr =
          typeof e?.stderr === 'string'
            ? e.stderr
            : Buffer.isBuffer(e?.stderr)
              ? e.stderr.toString('utf-8')
              : '';
        writeDiag(
          JSON.stringify({
            ts: Date.now(),
            command: args.join(' '),
            exitCode: e?.status ?? null,
            signal: e?.signal ?? e?.code ?? null,
            stderr: stderr.slice(0, 300),
          }),
        );
      }
      return null;
    }
  };
}

const defaultExecRewrite: ExecRewriteFn = makeDefaultExecRewrite();
const defaultBinaryOnPath: BinaryOnPathFn = makeBinaryOnPath();

/**
 * Try to rewrite a Bash command using `rtk rewrite`.
 * Returns the rewritten command or null if rtk can't/won't rewrite it.
 */
const RTK_PREFIXES = ['git ', 'grep ', 'rg ', 'find ', 'fd ', 'cat ', 'head ', 'tail ', 'ls ', 'diff ', 'wc '];

export function tryRtkRewrite(
  command: string,
  rtkPath: string,
  execRewrite: ExecRewriteFn = defaultExecRewrite,
  binaryOnPath: BinaryOnPathFn = defaultBinaryOnPath,
): { command: string; autoAllow: boolean } | null {
  // Multi-line commands (heredocs, scripts) are never handed to rtk: a
  // segment-by-segment rewrite cannot be trusted across line boundaries.
  if (/[\r\n]/.test(command)) return null;
  // Output a program reads (pipe into wc/grep/jq, $(...) capture, redirect to
  // a file, --porcelain and similar flags) never reaches the context window,
  // and rtk's filtering (commit caps, "[ok]" summaries) would corrupt it.
  if (feedsProgram(command)) return null;
  // Single commands: only attempt rewrite for commands rtk is designed to
  // handle. Compound commands go to rtk as-is — rtk rewrites segment by
  // segment and any segment (e.g. after `cd x &&`) may be rewritable.
  if (!isCompoundCommand(command)) {
    const binary = command.trimStart().split(/\s+/)[0] ?? '';
    if (!RTK_PREFIXES.some(p => command.trimStart().startsWith(p)) && binary !== 'git') {
      return null;
    }
  }
  const rewrite = execRewrite(rtkPath, ['rewrite', command]);
  if (!rewrite || rewrite.command === command) return null;
  if (rewriteNeedsMissingBinary(rewrite.command, binaryOnPath)) return null;
  return rewrite;
}

function defaultEnv() {
  return {
    rtkAvailable: false,
    rtkPath: null,
    jcodemunchAvailable: false,
    jcodemunchCwdIndexed: false,
    jcodemunchCwdRepo: null,
    jcodemunchKnownRepos: [] as string[],
    graphifyAvailable: false,
    graphifyGraphPath: null,
    detectedAt: Date.now(),
  };
}

/**
 * PreToolUse hook handler. Returns null to allow, a structured
 * EnforcementViolation ({ level, message }) to advise/block, or a
 * RewriteResult to transparently rewrite the tool call. Severity is
 * structural — the hook template switches on `level`, never on message-text
 * prefixes like '[BLOCK]', which can legitimately appear inside messages.
 *
 * Flow:
 * 1. Resolution-level blocks (file_modify, rtk_cat_code) — always block
 * 2. Transparent rewrite via rtk for Bash commands when rtk available
 * 3. Enforcement-level blocks (text_search with block enforcement) — block when rtk can't rewrite
 * 4. Advises and allows for remaining rules
 */
export function handlePreToolUse(
  tool: string,
  args: Record<string, unknown>,
  cache: SessionCache,
  config: HarnessConfig,
  cwd?: string,
  options?: ExecRewriteFn | HookOptions,
): EnforcementViolation | RewriteResult | null {
  const effectiveCwd = cwd ?? process.cwd();
  const resolvedOptions: HookOptions = typeof options === 'function'
    ? { execRewrite: options }
    : options ?? {};
  const rules = getDefaultRules(effectiveCwd);
  let match = findMatchingRule(tool, args, rules);
  const env = cache.getEnvironment() ?? defaultEnv();

  // Step 0: Scout explore — advise scout when jcodemunch available, fall through otherwise
  if (match?.intent === 'scout_explore') {
    if (env.jcodemunchAvailable) {
      const enforcement = getEffectiveEnforcement('scout_explore', config, match.enforcement);
      if (enforcement === 'silent') return null;
      // Advisory suppression with periodic re-advisory: first occurrence
      // advises, then every ADVISORY_READVISE_PERIOD-th suppressed
      // occurrence re-advises.
      if (enforcement === 'advise' && !cache.shouldAdvise('scout_explore')) return null;
      const level = enforcement === 'block' ? 'block' : 'advise';
      const prefix = level === 'block' ? '[BLOCK]' : '[ADVISE]';
      return {
        level,
        message: [
          `${prefix} Tool Router: scout_explore detected`,
          `advise: use scout — You MUST use Agent with subagent_type: "scout" instead of Explore when examining codebases. Scout uses jcodemunch and graphify MCP tools for token-efficient exploration (80%+ fewer tokens).`,
          level === 'block'
            ? 'This operation is blocked by .harness.yaml. Use the recommended tool instead.'
            : 'Do not dismiss this advisory. Switch to subagent_type: "scout" now.',
        ].join('\n'),
      };
    }
    // jcodemunch not available — fall through to file_discovery
    match = findMatchingRule(tool, args, rules, new Set(['scout_explore']));
  }

  // Step 1: Resolution-level blocks always win (file_modify, rtk_cat_code)
  if (match) {
    const resolution = resolve(match, env);
    if (resolution.action === 'block') {
      return {
        level: 'block',
        message: [
          `[BLOCK] Tool Router: ${match.intent} operation blocked`,
          `Reason: ${resolution.reason}`,
          'This operation is always blocked. Use the recommended alternative.',
        ].join('\n'),
      };
    }
  }

  // Step 1.7: Typed-agent dispatch — during sdd+/review+, steer a
  // general-purpose (or missing) subagent_type to rig's typed agents
  // (implementer / spec-reviewer / code-reviewer). Fires only for Agent/Task.
  if (tool === 'Agent' || tool === 'Task') {
    const typedViolation = checkTypedAgentDispatch(tool, args, config, cache);
    if (typedViolation) return typedViolation;
  }

  // Steps 1.5 + 1.6: pre-rewrite Bash checks, evaluated collect-then-pick:
  // every check runs before anything is returned, any block-level result
  // wins over any advisory, and only when nothing blocks does the first
  // advisory surface. This guarantees an advisory from one check can never
  // preempt a block from another. Both run before the rewrite steps (2 and
  // 3) because a block must win over a rewrite; that early return is safe
  // today because no UNSCOPED_TEST_PATTERNS command is rtk- or
  // python-rewritable — revisit if RTK_PREFIXES ever gains test runners.
  if (tool === 'Bash' && typeof args.command === 'string') {
    const preflight: EnforcementViolation[] = [];

    // Step 1.5: Test-scope check — during tdd+/sdd+, advise a scoped run
    // before a full-suite command executes. Hooks are separate processes, so
    // phase and source-edit history come from the session cache (persisted
    // by the PostToolUse hook), not a FileTracker. No first-occurrence
    // suppression: every unscoped run is flagged.
    const scopeViolation = checkTestScope(
      args.command,
      cache.getCurrentPhase(),
      cache.getEditedFiles('source'),
      config,
    );
    if (scopeViolation) preflight.push(scopeViolation);

    // Step 1.6: Branch discipline — git commit/push on a protected branch
    // advises on the first occurrence and every ADVISORY_READVISE_PERIOD-th
    // suppressed occurrence thereafter (or blocks, per rules.workflow).
    // Scans every
    // quote-aware compound segment, so `cd /tmp && git commit` is still
    // caught. A suppressed advisory still costs zero git subprocesses.
    const branchExec: ExecFn = resolvedOptions.branchExec
      ?? ((cmd) => execSync(cmd, { encoding: 'utf-8', cwd: effectiveCwd, timeout: 5000 }) as string);
    const discipline = checkBranchDisciplineCommand(args.command, config, cache, branchExec);
    if (discipline) preflight.push(discipline);

    const blocked = preflight.find(r => r.level === 'block');
    if (blocked) return blocked;
    if (preflight.length > 0) return preflight[0];
  }

  // Step 2: Python environment rewrite for Bash commands (skip compound commands)
  if (tool === 'Bash' && typeof args.command === 'string' && !isCompoundCommand(args.command)) {
    const pythonEnv = cache.getPythonEnv();
    if (pythonEnv) {
      const rewritten = tryPythonRewrite(args.command, effectiveCwd, pythonEnv, resolvedOptions.existsCheck);
      if (rewritten) {
        // A path fix, not an approval: `pip install` and `python -c` resolve
        // here too, so Claude Code's own permission rules decide.
        return { type: 'rewrite', command: rewritten, original: args.command, autoAllow: false };
      }
    }
  }

  // Step 2.5: jcodemunch divert — for high-value Bash read/search shapes,
  // advise jcodemunch INSTEAD of rewriting to rtk (Step 3). Suppressed turns
  // (advise level) and silent level fall through to Step 3 so rtk still
  // optimizes them; block level always fires (never suppressed, never calls
  // shouldAdvise). Compound commands skip this step (same guard as Step 3).
  if (tool === 'Bash' && typeof args.command === 'string' && !isCompoundCommand(args.command)) {
    if (env.jcodemunchAvailable && env.jcodemunchCwdIndexed) {
      const outlineBytes = config.rules.tool_routing?.jcodemunch_divert_outline_bytes ?? 8192;
      const exists = resolvedOptions.existsCheck ?? ((p: string) => { try { return existsSync(p); } catch { return false; } });
      const stat = resolvedOptions.statCheck ?? ((p: string) => { try { const s = statSync(p); return { size: s.size, isFile: s.isFile() }; } catch { return { size: 0, isFile: false }; } });
      const decision = scoreJcodemunchValue(args.command, { existsCheck: exists, statCheck: stat, outlineBytes });
      if (decision) {
        const level = config.rules.tool_routing?.jcodemunch_divert ?? 'advise';
        if (level !== 'silent') {
          // Block always fires; advise respects the per-shape divert cycle.
          const fire = level === 'block' || cache.shouldAdvise(`jm_divert:${decision.shape}`, DIVERT_READVISE_PERIOD);
          if (fire) {
            const prefix = level === 'block' ? '[BLOCK]' : '[ADVISE]';
            const label = decision.shape === 'outline' ? 'big-file outline' : 'symbol search';
            return {
              level,
              message: [
                `${prefix} Tool Router: high-value jcodemunch opportunity (${label})`,
                `advise: use ${decision.jmTool} — ${decision.reason}`,
                level === 'block'
                  ? 'This operation is blocked by .harness.yaml. Use the recommended tool instead.'
                  : 'Consider using the recommended tool for better efficiency.',
              ].join('\n'),
            };
          }
        }
      }
    }
  }

  // Step 3: Transparent rewrite via rtk for Bash commands. Compound commands
  // (pipes, &&, ||, ;) are included: rtk rewrite handles them segment by
  // segment and its exit code still decides autoAllow. Blocks above already won.
  if (tool === 'Bash' && typeof args.command === 'string') {
    if (env.rtkAvailable && env.rtkPath) {
      const rewrite = tryRtkRewrite(
        args.command, env.rtkPath, resolvedOptions.execRewrite, resolvedOptions.binaryOnPath,
      );
      if (rewrite) {
        // Exact rewrite count, incremented at emission — independent of
        // PostToolUse's rtkCalls (a command-text heuristic that also counts
        // explicit `rtk ...` invocations). The rewrite is invisible in
        // transcripts (Claude Code records the original command), so this
        // counter is the only precise record that routing actually happened.
        cache.incrementMetricCounter('rtkRewrites');
        return { type: 'rewrite', command: rewrite.command, original: args.command, autoAllow: rewrite.autoAllow };
      }
    }
  }

  // Step 4: No match = pass through
  if (!match) return null;

  // Step 4b: Compound commands skip advisory (but file_modify still blocks above).
  if (
    tool === 'Bash' &&
    typeof args.command === 'string' &&
    isCompoundCommand(args.command)
  ) {
    return null;
  }

  // Step 5: Enforcement-level blocks and advises
  const resolution = resolve(match, env);
  if (resolution.action === 'allow') return null;

  const enforcementLevel = getEffectiveEnforcement(match.intent, config, match.enforcement);

  if (enforcementLevel === 'silent') return null;

  // Advisory suppression with periodic re-advisory: the first occurrence per
  // intent advises, then every ADVISORY_READVISE_PERIOD-th suppressed
  // occurrence re-advises so an ignored advisory resurfaces instead of
  // disappearing for the session.
  if (resolution.action === 'advise' && enforcementLevel === 'advise') {
    if (!cache.shouldAdvise(match.intent)) return null;
  }

  if (resolution.action === 'advise') {
    const level = enforcementLevel === 'block' ? 'block' : 'advise';
    const prefix = level === 'block' ? '[BLOCK]' : '[ADVISE]';
    return {
      level,
      message: [
        `${prefix} Tool Router: ${match.intent} detected`,
        `advise: use ${resolution.tool} — ${resolution.reason}`,
        level === 'block'
          ? 'This operation is blocked by .harness.yaml. Use the recommended tool instead.'
          : 'Consider using the recommended tool for better efficiency.',
      ].join('\n'),
    };
  }

  return null;
}

const INTENT_CONFIG_KEYS: Record<string, string> = {
  text_search: 'grep',
  file_discovery: 'find',
  file_read: 'cat',
  file_modify: 'sed_i',
  native_read: 'native_read',
  native_grep: 'native_grep',
  native_glob: 'native_glob',
  rtk_cat_code: 'rtk_cat_code',
  scout_explore: 'scout_explore',
};

function getEffectiveEnforcement(
  intent: string,
  config: HarnessConfig,
  ruleDefault: string,
): string {
  const configRules = config.rules as Record<string, Record<string, unknown>>;
  const toolRouting = configRules.tool_routing;
  if (toolRouting) {
    const configKey = INTENT_CONFIG_KEYS[intent] ?? intent;
    if (typeof toolRouting[configKey] === 'string') {
      return toolRouting[configKey] as string;
    }
  }
  return ruleDefault;
}
