#!/usr/bin/env node
/**
 * @rig-generated
 * rig: PostToolUse hook
 * Project: {{PROJECT_NAME}}
 * Generated: {{GENERATED_DATE}}
 *
 * Enforces stale test detection, constitutional rules, zero-defect.
 * Also registered for PostToolUseFailure, where only zero-defect runs.
 * Config: .harness.yaml
 */
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

(async () => {
  let handlePostToolUse: any;
  let handlePostToolUseFailure: any;
  let FileTracker: any;
  let SessionCache: any;
  let loadConfig: any;

  try {
    const enforcement = await import('{{RIG_DIST_PATH}}/enforcement/post-tool-use.js');
    handlePostToolUse = enforcement.handlePostToolUse;
    handlePostToolUseFailure = enforcement.handlePostToolUseFailure;
    const tracker = await import('{{RIG_DIST_PATH}}/enforcement/file-tracker.js');
    FileTracker = tracker.FileTracker;
    const cache = await import('{{RIG_DIST_PATH}}/session/cache.js');
    SessionCache = cache.SessionCache;
    const config = await import('{{RIG_DIST_PATH}}/config.js');
    loadConfig = config.loadConfig;
  } catch (err) {
    // rig dist not available — exit cleanly (silent unless debugging)
    if (process.env.RIG_DEBUG) console.error('[rig] post-tool-use: could not load rig from {{RIG_DIST_PATH}}:', err);
    process.exit(0);
  }

  const cwd = process.cwd();

  // Parse stdin first to extract session_id for cache isolation
  let input: any = {};
  try {
    input = JSON.parse(readFileSync(0, 'utf-8') || '{}');
  } catch {
    // Malformed input — exit cleanly
    process.exit(0);
  }

  const isFailure = input.hook_event_name === 'PostToolUseFailure';
  if (isFailure && input.tool_name === 'Bash' && input.is_interrupt === true) return;

  const cache = new SessionCache(cwd, input.session_id);
  const tracker = new FileTracker();

  // execFn powers external-directory graphify stats capture; without it that
  // branch of handlePostToolUse is dead code.
  const execFn = (cmd: string, opts?: { timeout?: number }) =>
    execSync(cmd, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], ...opts }) as string;

  loadConfig(resolve(cwd, '.harness.yaml')).then((config: any) => {
    // Successful Bash calls carry output in tool_response. Failed calls carry it in error.
    const result = isFailure
      ? handlePostToolUseFailure(input.tool_name, input.tool_input ?? {}, input.error, cache, config, execFn)
      : handlePostToolUse(input.tool_name, input.tool_input, tracker, cache, config, execFn, input.tool_response);

    if (result) {
      // The severity comes from the structured result's level, derived by the
      // checks themselves — never from sniffing the message text, which can
      // embed arbitrary tool output (e.g. the literal string '[BLOCK]').
      if (result.level === 'block') {
        // Block-level violations: exit 2 + stderr. PostToolUse cannot undo the
        // tool call, but Claude Code feeds stderr back to the agent as an error.
        console.error(result.message);
        process.exit(2); // surface to agent as error
      }
      // Advise-level violations: agent-visible additionalContext JSON.
      // Plain text on exit 0 only reaches the human UI, never the agent.
      console.log(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: isFailure ? 'PostToolUseFailure' : 'PostToolUse',
          additionalContext: result.message,
        },
      }));
    }
    process.exit(0);
  }).catch((err: unknown) => {
    // Config load or handler failed — exit cleanly
    if (process.env.RIG_DEBUG) console.error('[rig] post-tool-use: config load or handler error:', err);
    process.exit(0);
  });
})();
