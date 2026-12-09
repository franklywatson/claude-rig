import { FileTracker } from './file-tracker.js';
import type { EnforcementViolation, HarnessConfig } from '../types.js';

/** Maximum files listed individually in the advisory. */
export const STALE_LIST_CAP = 5;

/**
 * Check if source files were edited without corresponding test file updates.
 * Returns null if no stale tests detected, or a violation carrying its level.
 */
export function checkStaleTests(tracker: FileTracker, config: HarnessConfig): EnforcementViolation | null {
  const gracePeriod = config.rules.stale_tests?.grace_period ?? 0;
  const enforcement = config.rules.stale_tests?.enforcement ?? 'advise';
  if (enforcement === 'silent') return null;
  const stale = tracker.getStaleSources(gracePeriod);

  if (stale.length === 0) return null;

  const level = enforcement === 'block' ? 'block' : 'advise';
  const prefix = level === 'block' ? '[BLOCK]' : '[ADVISE]';
  const currentTurn = stale.reduce((max, s) => Math.max(max, s.turn), 0);

  // One entry per file (its most recent edit), newest first, capped.
  const latest = new Map<string, number>();
  for (const edit of stale) latest.set(edit.file, Math.max(latest.get(edit.file) ?? 0, edit.turn));
  const files = [...latest.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  const lines = [
    `${prefix} STALE TEST WARNING`,
    '',
    'The following source files were modified without updating their tests:',
  ];

  for (const [file, turn] of files.slice(0, STALE_LIST_CAP)) {
    const turnsAgo = currentTurn - turn + 1;
    const turnsLabel = turnsAgo === 1 ? '1 turn ago' : `${turnsAgo} turns ago`;
    lines.push(`  - ${file} (edited ${turnsLabel})`);
  }
  if (files.length > STALE_LIST_CAP) lines.push(`  - …and ${files.length - STALE_LIST_CAP} more`);

  lines.push('');
  lines.push('These test passes may be false positives — the tests still validate old behavior.');
  lines.push('Either update the tests to reflect the changes, or explicitly confirm the changes');
  lines.push("don't affect test assertions.");

  return { level, message: lines.join('\n') };
}

/**
 * Stable identity of the current stale source-file set: sorted, de-duplicated
 * file paths joined by '|', or '' when nothing is stale. The PostToolUse
 * handler feeds this to SessionCache.updateStaleKey so an unchanged stale set
 * doesn't re-emit the (often growing) advisory on every Edit/Write. The set is
 * de-duplicated because a file edited across several turns produces one
 * getStaleSources entry per turn — without it, a third identical edit would
 * look like a changed set.
 */
export function staleSetKey(tracker: FileTracker, config: HarnessConfig): string {
  const gracePeriod = config.rules.stale_tests?.grace_period ?? 0;
  const files = tracker.getStaleSources(gracePeriod).map(edit => edit.file);
  return [...new Set(files)].sort().join('|');
}
