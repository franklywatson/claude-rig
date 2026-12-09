import { stripVTControlCharacters } from 'node:util';
import type { EnforcementViolation, HarnessConfig } from '../types.js';

// Reporter titles, source excerpts and command echoes can quote a diagnostic.
const RESULT_METADATA = /^(?:[✓✔↓]\s|ok \d+\b|# Subtest: |PASS\s|[$>] |(?:stdout|stderr) \| |\d+\s*\|)/;
const FAILED_CASE_TITLE = /^[✗×✕✖]\s/;

export function filterTestOutput(output: string, event: 'success' | 'failure') {
  const diagnostics: string[] = [];
  const context: string[] = [];
  for (const raw of output.split('\n')) {
    const plain = stripVTControlCharacters(raw).trimStart();
    if (RESULT_METADATA.test(plain)) continue;
    // A failed case name is useful in the fallback, even when it quotes an error.
    if (event === 'failure') context.push(plain);
    if (!FAILED_CASE_TITLE.test(plain)) diagnostics.push(event === 'failure' ? plain : raw);
  }
  return { diagnostics, context };
}

const FAILURE_PATTERNS = [
  /\bFAIL(?:ED)?\b/,
  /\bERROR\b/,
  /\berror TS\d{4}\b/,
  /\b\d+ failed\b/,
];

/** True when test output contains a failure indicator (same patterns as checkZeroDefect). */
export function hasTestFailure(testOutput: string): boolean {
  return FAILURE_PATTERNS.some(p => p.test(testOutput));
}

const FAILURE_LINE_PATTERNS = [
  /^\s*(FAIL|FAILED)\s+/,
  /^\s*ERROR\s+/,
  /\berror TS\d{4}\b/,
];

export function isNamedFailureLine(line: string): boolean {
  return FAILURE_LINE_PATTERNS.some(pattern => pattern.test(line));
}

export function clipDiagnostic(line: string): string {
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}

/**
 * Phases whose runs expect failing tests (the RED step of red-green-refactor).
 * Mirrors SCOPED_PHASES in test-scope.ts and post-tool-use.ts — all three list
 * the phases where a full-suite failure is not yet a defect to block on.
 */
const SCOPED_PHASES = ['tdd+', 'sdd+'];

/**
 * Extract a test file path from a failure line.
 * Handles vitest/jest `FAIL tests/foo.test.ts` and pytest `FAILED tests/test_foo.py`.
 */
function extractFilePath(line: string): string | null {
  // vitest/jest: FAIL tests/foo.test.ts
  let match = line.match(/FAIL\s+(\S+)/);
  if (match) return match[1];
  // pytest: FAILED tests/test_foo.py::test_name
  match = line.match(/FAILED\s+(\S+)/);
  if (match) return match[1];
  // ERROR: ERROR tests/setup.ts
  match = line.match(/ERROR\s+(\S+)/);
  if (match) return match[1];
  // TypeScript: error TS2322 in src/foo.ts(42,5)
  match = line.match(/error\s+TS\d+\s+.*?(\S+\.\w+)\(/);
  if (match) return match[1];
  return null;
}

/**
 * Derive a test file path from a source file path.
 * e.g., src/router/resolver.ts -> tests/router/resolver.test.ts
 */
function sourceToTestPath(sourceFile: string): string {
  const base = sourceFile.replace(/^src\//, '').replace(/\.\w+$/, '');
  return `tests/${base}.test.ts`;
}

/**
 * Check if a failing test file is related to a changed source file.
 */
function isRelatedToChangedFile(testFile: string, changedFiles: string[]): boolean {
  // Direct match: test file itself was changed
  if (changedFiles.includes(testFile)) return true;

  // Source-to-test mapping: changed src/foo.ts relates to tests/foo.test.ts
  for (const changed of changedFiles) {
    const derived = sourceToTestPath(changed);
    if (testFile === derived) return true;
  }

  return false;
}

/**
 * True when a failing test file (as the runner prints it, usually relative)
 * is one the session itself wrote or edited (recorded as absolute or relative).
 */
function isSessionTestFile(testFile: string, sessionTestFiles: string[]): boolean {
  const rel = testFile.replace(/^\.\//, '');
  return sessionTestFiles.some(f => f === rel || f.endsWith(`/${rel}`));
}

/** Split named failure lines into those in session-written tests and the rest. */
function splitSessionFailures(lines: string[], sessionTestFiles: string[]): { session: string[]; other: string[] } {
  const session: string[] = [];
  const other: string[] = [];
  for (const line of lines) {
    const filePath = extractFilePath(line);
    if (filePath && isSessionTestFile(filePath, sessionTestFiles)) session.push(line);
    else other.push(line);
  }
  return { session, other };
}

export interface ClassifiedFailure {
  regressions: string[];
  preExisting: string[];
}

/**
 * Classify test failures as regressions (in-branch) or pre-existing.
 */
export function classifyFailures(testOutput: string, changedFiles: string[]): ClassifiedFailure {
  const lines = testOutput.split('\n');
  const failureLines: string[] = [];

  for (const line of lines) {
    if (isNamedFailureLine(line)) {
      failureLines.push(line.trim());
    }
  }

  const regressions: string[] = [];
  const preExisting: string[] = [];

  for (const line of failureLines) {
    const filePath = extractFilePath(line);
    if (!filePath) {
      // Can't classify without a file path — treat as regression
      regressions.push(line);
      continue;
    }

    if (isRelatedToChangedFile(filePath, changedFiles)) {
      regressions.push(line);
    } else {
      preExisting.push(line);
    }
  }

  return { regressions, preExisting };
}

/**
 * Check test output for failures and errors.
 * Returns null if clean, or a zero-defect violation carrying its level.
 * When changedFiles is provided, classifies failures as regressions vs pre-existing.
 *
 * Phase-aware: during a scoped-execution phase (tdd+/sdd+), a failing test is
 * the expected RED step of red-green-refactor — indistinguishable from a
 * regression to a pattern match — so blocking is downgraded to advisory. The
 * block applies outside scoped phases (e.g. verify+), where a green suite is
 * mandatory. Mirrors checkTestScope's phase gating. currentPhase is omitted by
 * callers that don't track phase, leaving the strict behavior unchanged.
 *
 * sessionTestFiles: test files the session wrote or edited. A failure in one
 * of those is the RED step of a test just written, in any phase, so it is
 * reported as advisory. Only failures in tests the session did not touch can
 * block.
 */
export function checkZeroDefect(
  testOutput: string,
  config: HarnessConfig,
  changedFiles?: string[],
  currentPhase?: string | null,
  sessionTestFiles: string[] = [],
): EnforcementViolation | null {
  const tolerance = config.rules.zero_defect?.tolerance ?? 'strict';
  const unrelatedErrors = config.rules.zero_defect?.unrelated_errors ?? 'advise';

  const hasFailure = FAILURE_PATTERNS.some(p => p.test(testOutput));
  if (!hasFailure) return null;

  // During tdd+/sdd+, failing tests are expected (RED). Cap the level at
  // advisory so the loop isn't blocked on every RED run; the message formatters
  // derive their level from this effective tolerance.
  const inScopedPhase = currentPhase != null && SCOPED_PHASES.includes(currentPhase);
  const effectiveTolerance = inScopedPhase ? 'permissive' : tolerance;

  const named = testOutput.split('\n').filter(isNamedFailureLine).map(l => l.trim());
  const { session: sessionFailures, other: otherFailures } = splitSessionFailures(named, sessionTestFiles);
  const sessionPart = sessionFailures.length > 0 ? formatSessionTestsMessage(sessionFailures) : null;

  // Every named failure is in a test the session wrote or edited: advise only.
  if (sessionPart && otherFailures.length === 0) return sessionPart;

  // No changed files provided — use original behavior for the rest
  if (!changedFiles) {
    const rest = formatViolation(sessionPart ? otherFailures.join('\n') : testOutput, effectiveTolerance);
    return sessionPart ? combine([rest, sessionPart]) : rest;
  }

  // Classify the failures outside session-written tests
  const { regressions, preExisting } = classifyFailures(
    sessionPart ? otherFailures.join('\n') : testOutput, changedFiles,
  );

  // No regressions — check pre-existing handling
  if (regressions.length === 0) {
    if (unrelatedErrors === 'silent' || preExisting.length === 0) return sessionPart;
    if (unrelatedErrors === 'advise') {
      return combine([formatPreExistingMessage(preExisting), sessionPart]);
    }
    // block: fall through to format all as violations
    return combine([formatViolation(preExisting.join('\n'), effectiveTolerance), sessionPart]);
  }

  // Has regressions — always block on those
  const parts: EnforcementViolation[] = [];

  if (regressions.length > 0) {
    parts.push(formatRegressionsMessage(regressions, effectiveTolerance));
  }

  if (preExisting.length > 0 && unrelatedErrors !== 'silent') {
    parts.push(formatPreExistingMessage(preExisting));
  }

  return combine([...parts, sessionPart]);
}

/** Join violations; any block-level part makes the whole result block-level. */
function combine(parts: (EnforcementViolation | null)[]): EnforcementViolation | null {
  const present = parts.filter((p): p is EnforcementViolation => p !== null);
  if (present.length === 0) return null;
  if (present.length === 1) return present[0];
  return {
    level: present.some(p => p.level === 'block') ? 'block' : 'advise',
    message: present.map(p => p.message).join('\n\n---\n\n'),
  };
}

function formatSessionTestsMessage(failures: string[]): EnforcementViolation {
  // A test the session just wrote or edited is expected to fail first (RED),
  // so these never escalate the combined result to block on their own.
  return {
    level: 'advise',
    message: [
      '[ADVISE] FAILING TEST(S) WRITTEN OR EDITED THIS SESSION',
      '',
      `${failures.length} failure(s) in tests written or edited this session:`,
      ...failures.slice(0, 10).map(l => `  ${clipDiagnostic(l)}`),
      '',
      'Expected while a new test is red. Make them pass before you finish.',
    ].join('\n'),
  };
}

function formatViolation(testOutput: string, tolerance: string): EnforcementViolation {
  const lines = testOutput.split('\n');
  const failureLines: string[] = [];
  for (const line of lines) {
    if (isNamedFailureLine(line)) {
      failureLines.push(line.trim());
    }
  }

  const level = tolerance === 'strict' ? 'block' : 'advise';
  const prefix = level === 'block' ? '[BLOCK]' : '[ADVISE]';

  return {
    level,
    message: [
      `${prefix} ZERO-DEFECT VIOLATION`,
      '',
      `${failureLines.length} failure(s) found:`,
      ...failureLines.slice(0, 10).map(l => `  ${clipDiagnostic(l)}`),
      '',
      'Zero-defect tolerance: every error, warning, and failure must be addressed.',
      '"This failure is unrelated" is never acceptable.',
      'Fix ALL errors before proceeding.',
    ].join('\n'),
  };
}

function formatRegressionsMessage(regressions: string[], tolerance: string): EnforcementViolation {
  const level = tolerance === 'strict' ? 'block' : 'advise';
  const prefix = level === 'block' ? '[BLOCK]' : '[ADVISE]';

  return {
    level,
    message: [
      `${prefix} REGRESSION(S) DETECTED`,
      '',
      `${regressions.length} regression(s) in files you changed:`,
      ...regressions.slice(0, 10).map(l => `  ${clipDiagnostic(l)}`),
      '',
      'These failures are in your branch. Fix them before proceeding.',
    ].join('\n'),
  };
}

function formatPreExistingMessage(preExisting: string[]): EnforcementViolation {
  // Pre-existing failures are always advisory: they predate the branch, so
  // they never escalate the combined result to block on their own.
  return {
    level: 'advise',
    message: [
      '[ADVISE] PRE-EXISTING FAILURE(S)',
      '',
      `${preExisting.length} pre-existing failure(s) in untouched files:`,
      ...preExisting.slice(0, 10).map(l => `  ${clipDiagnostic(l)}`),
      '',
      'These failures existed before your changes. Consider fixing them separately.',
    ].join('\n'),
  };
}
