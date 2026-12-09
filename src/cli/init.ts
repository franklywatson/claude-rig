import { execSync } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync, writeFileSync, unlinkSync, readdirSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, basename, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { renderTemplate } from './renderer.js';
import { GRAPHIFY_OUT_DIR } from '../constants.js';
import { DEFAULT_CONFIG } from '../config.js';
import { stringify as yamlStringify } from 'yaml';
import { detectEnvironment, type ExecFn } from '../session/environment.js';
import { REQUIRED_PERMISSIONS, BROAD_BASH_PERMISSIONS } from './permissions.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const TEMPLATES_DIR = resolve(__dirname, '..', '..', 'templates');

interface InitOptions {
  force: boolean;
  broadPermissions?: boolean;
  exec?: ExecFn;
  /** Test seam: rig's dist directory. Defaults to the directory this module runs from. */
  rigDistDir?: string;
}

/**
 * The rig dist directory as the base of the generated hooks' import
 * specifiers. A file URL loads where a bare path does not: on Windows, where
 * a drive-letter path is not a valid import specifier and its backslashes are
 * read as string escapes, and on any install path containing `#` or `%`.
 * A `?` in the path is not covered: tsx decodes `%3F` back into a query
 * string, the import fails, and the hook then fails open. `initCommand`
 * therefore refuses to generate hooks for such an install path
 * ({@link RigInstallPathError}). The apostrophe is escaped because the
 * templates embed this in a single-quoted string.
 */
export function hookImportBase(distDir: string): string {
  return pathToFileURL(distDir).href.replace(/'/g, '%27');
}

/**
 * Make a value safe to render into a generated hook's `/** ... *\/` header
 * comment: neutralize `*\/` (which would end the comment early and leave the
 * rest of the line as code) and collapse line breaks so the value stays on its
 * comment line. Applied at the render context, not inside renderTemplate.
 */
export function commentSafe(value: string): string {
  return value.replace(/\*\//g, '*\\/').replace(/[\r\n]+/g, ' ');
}

/**
 * Raised when rig's own install location cannot produce working hooks. The CLI
 * reports it as a one-line message; any other init error keeps its stack.
 */
export class RigInstallPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RigInstallPathError';
  }
}

/** What an init run did to files that were already on disk. */
export interface InitReport {
  /** Project-relative paths whose edited content was moved to `<path>.rig-backup` before replacement. */
  backedUp: string[];
  /** Project-relative paths replaced with the new template (unchanged since install, so no backup). */
  replaced: string[];
}

const INSTALL_RECORD_FILE = '.rig-installed.json';
const BACKUP_SUFFIX = '.rig-backup';

/** First free backup name for `abs`: .rig-backup, then .rig-backup.1, .rig-backup.2, ... */
function freeBackupPath(abs: string): string {
  let candidate = abs + BACKUP_SUFFIX;
  for (let n = 1; existsSync(candidate); n++) candidate = `${abs}${BACKUP_SUFFIX}.${n}`;
  return candidate;
}

/** Hashes of the files rig installed, keyed by project-relative POSIX path. */
export interface InstallRecord {
  root: string;
  files: Record<string, string>;
}

export function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function recordKey(projectDir: string, filePath: string): string {
  return relative(projectDir, filePath).split(sep).join('/');
}

export function readInstallRecord(projectDir: string): InstallRecord {
  const empty: InstallRecord = { root: projectDir, files: {} };
  const recordPath = join(projectDir, '.claude', INSTALL_RECORD_FILE);
  if (!existsSync(recordPath)) return empty;
  try {
    const parsed = JSON.parse(readFileSync(recordPath, 'utf-8')) as { files?: unknown };
    if (!parsed.files || typeof parsed.files !== 'object') return empty;
    for (const [k, v] of Object.entries(parsed.files as Record<string, unknown>)) {
      if (typeof v === 'string') empty.files[k] = v;
    }
  } catch {
    // A corrupt record is treated as absent: every rig-marked file is then backed up.
  }
  return empty;
}

export function writeInstallRecord(projectDir: string, record: InstallRecord): void {
  const recordPath = join(projectDir, '.claude', INSTALL_RECORD_FILE);
  mkdirSync(join(projectDir, '.claude'), { recursive: true });
  writeFileSync(recordPath, JSON.stringify({ version: 1, files: record.files }, null, 2) + '\n');
}

/**
 * Remove a file rig shipped in an earlier release (for a later release that
 * drops it). Unedited since install: deleted. Rig-marked but edited or
 * unrecorded: moved to `<path>.rig-backup`. No marker: the user's file, kept.
 */
export function removeShippedFile(
  path: string,
  record: InstallRecord,
): 'missing' | 'removed' | 'backed-up' | 'kept' {
  const abs = resolve(record.root, path);
  if (!existsSync(abs)) return 'missing';
  const key = recordKey(record.root, abs);
  const recorded = record.files[key];
  const current = readFileSync(abs, 'utf-8');
  let outcome: 'removed' | 'backed-up' | 'kept';
  if (recorded !== undefined && sha256(current) === recorded) {
    unlinkSync(abs);
    outcome = 'removed';
  } else if (isRigGenerated(abs)) {
    renameSync(abs, freeBackupPath(abs));
    outcome = 'backed-up';
  } else {
    return 'kept';
  }
  delete record.files[key];
  return outcome;
}

interface InstallContext {
  projectDir: string;
  record: InstallRecord;
  report: InitReport;
  force: boolean;
}

export async function initCommand(projectDir: string, options: InitOptions): Promise<InitReport> {
  const rigDistDir = options.rigDistDir ?? resolve(__dirname, '..');
  if (rigDistDir.includes('?')) {
    throw new RigInstallPathError(
      `rig is installed at a path containing "?": ${rigDistDir}. ` +
      'Generated hooks would silently fail to load under tsx. ' +
      'Move or reinstall rig somewhere without a "?" in its path, then run rig init again.',
    );
  }
  const claudeDir = join(projectDir, '.claude');
  const projectName = basename(projectDir);
  const generatedDate = new Date().toISOString().split('T')[0];
  const rigDistPath = hookImportBase(rigDistDir);

  // Build render context with environment-aware variables
  const renderContext: Record<string, string> = {
    PROJECT_NAME: commentSafe(projectName),
    GENERATED_DATE: generatedDate,
    RIG_DIST_PATH: rigDistPath,
  };

  let rtkAvailable = false;
  try {
    const env = await detectEnvironment(projectDir, options.exec);
    rtkAvailable = env.rtkAvailable;
    if (env.rtkAvailable && env.rtkPath) {
      renderContext.RTK_PATH = commentSafe(env.rtkPath);
    }
    if (env.jcodemunchAvailable) {
      renderContext.JCODEMUNCH_AVAILABLE = 'true';
    }
  } catch {
    // Environment detection is best-effort; templates render with available vars
  }

  // Create directory structure
  const dirs = [
    join(claudeDir, 'hooks', 'scripts'),
    join(claudeDir, 'skills'),
    join(claudeDir, 'agents'),
  ];
  for (const dir of dirs) {
    mkdirSync(dir, { recursive: true });
  }

  const install: InstallContext = {
    projectDir,
    record: readInstallRecord(projectDir),
    report: { backedUp: [], replaced: [] },
    force: options.force,
  };

  // Copy and render hook scripts
  const hookTemplates = ['pre-tool-use.ts', 'post-tool-use.ts', 'session-start.ts'];

  // Prune old-format hooks (pre-scripts layout: files directly in .claude/hooks/)
  const hooksDir = join(claudeDir, 'hooks');
  for (const hookFile of hookTemplates) {
    const oldPath = join(hooksDir, hookFile);
    if (existsSync(oldPath)) {
      unlinkSync(oldPath);
    }
  }

  for (const hookFile of hookTemplates) {
    const src = join(TEMPLATES_DIR, 'hooks', hookFile);
    const dest = join(claudeDir, 'hooks', 'scripts', hookFile);
    copyGeneratedTemplate(src, dest, renderContext);
  }

  // Copy skill templates
  const skillDirs = ['loop-design', 'gated-plan', 'brain-plus', 'plan-plus', 'tdd-plus', 'sdd-plus', 'verify-plus', 'review-plus', 'debug-plus', 'verify-harness', 'savings', 'investigate'];
  for (const skillDir of skillDirs) {
    const srcDir = join(TEMPLATES_DIR, 'skills', skillDir);
    if (!existsSync(srcDir)) continue;
    const destDir = join(claudeDir, 'skills', skillDir);
    mkdirSync(destDir, { recursive: true });
    copyUserTemplate(
      join(srcDir, 'SKILL.md'),
      join(destDir, 'SKILL.md'),
      renderContext,
      install,
    );
  }

  // Copy agent templates
  const agentFiles = ['scout.md', 'code-reviewer.md', 'spec-reviewer.md', 'implementer.md'];
  for (const agentFile of agentFiles) {
    const src = join(TEMPLATES_DIR, 'agents', agentFile);
    if (!existsSync(src)) continue;
    copyUserTemplate(src, join(claudeDir, 'agents', agentFile), renderContext, install);
  }

  // Copy shared skill references (one source template, installed into each
  // consuming skill's references/ directory)
  const referenceInstalls: Array<{ file: string; skill: string }> = [
    { file: 'agent-loops.md', skill: 'loop-design' },
    { file: 'agent-loops.md', skill: 'gated-plan' },
  ];
  for (const ref of referenceInstalls) {
    const src = join(TEMPLATES_DIR, 'references', ref.file);
    if (!existsSync(src)) continue;
    const destDir = join(claudeDir, 'skills', ref.skill, 'references');
    mkdirSync(destDir, { recursive: true });
    copyUserTemplate(src, join(destDir, ref.file), renderContext, install);
  }

  // Write default config
  // .harness.yaml carries user enforcement policy — never reset it on --force;
  // a template refresh must not change what the user chose to enforce.
  const configPath = join(projectDir, '.harness.yaml');
  if (!existsSync(configPath)) {
    writeFileSync(configPath, yamlStringify(DEFAULT_CONFIG, { lineWidth: 0 }));
  }

  // Create graphify-out directory (graph built on-demand, no placeholder)
  const graphifyDir = join(projectDir, GRAPHIFY_OUT_DIR);
  if (!existsSync(graphifyDir)) {
    mkdirSync(graphifyDir, { recursive: true });
  }

  // Update settings.json with hook registrations
  const npxCommand = resolveNpxPath(options.exec);
  updateSettingsJson(claudeDir, npxCommand, rtkAvailable, options.broadPermissions ?? false);

  // Update .gitignore with rig-managed section
  updateGitignore(projectDir);

  writeInstallRecord(projectDir, install.record);
  return install.report;
}

const GITIGNORE_MARKER_START = '# --- rig-managed (do not edit below) ---';
const GITIGNORE_MARKER_END = '# --- end rig-managed ---';
const GITIGNORE_ENTRIES = [
  '.harness.yaml.local',
  '*.session-cache.json',
  `${GRAPHIFY_OUT_DIR}/`,
];

function updateGitignore(projectDir: string): void {
  const gitignorePath = join(projectDir, '.gitignore');
  let content = '';

  if (existsSync(gitignorePath)) {
    content = readFileSync(gitignorePath, 'utf-8');
  }

  // Check if rig-managed section already exists
  if (content.includes(GITIGNORE_MARKER_START)) {
    // Update entries within existing section if any are missing
    const startIdx = content.indexOf(GITIGNORE_MARKER_START);
    const endIdx = content.indexOf(GITIGNORE_MARKER_END);
    if (endIdx > startIdx) {
      const section = content.substring(startIdx, endIdx + GITIGNORE_MARKER_END.length);
      let updated = section;
      for (const entry of GITIGNORE_ENTRIES) {
        if (!section.includes(entry)) {
          // Insert before the end marker
          updated = updated.replace(GITIGNORE_MARKER_END, `${entry}\n${GITIGNORE_MARKER_END}`);
        }
      }
      if (updated !== section) {
        writeFileSync(gitignorePath, content.replace(section, updated));
      }
    }
    return;
  }

  // Append rig-managed section
  const section = [
    '',
    GITIGNORE_MARKER_START,
    ...GITIGNORE_ENTRIES.map(e => e),
    GITIGNORE_MARKER_END,
    '',
  ].join('\n');

  writeFileSync(gitignorePath, content + section);
}

function isRigGenerated(filePath: string): boolean {
  if (!existsSync(filePath)) return false;
  const content = readFileSync(filePath, 'utf-8');
  return content.includes('@rig-generated') || content.includes('<!-- rig-generated -->');
}

function copyGeneratedTemplate(
  src: string,
  dest: string,
  context: Record<string, string>,
): void {
  // Always overwrite: hook scripts are generated code users shouldn't edit.
  const content = readFileSync(src, 'utf-8');
  writeFileSync(dest, renderTemplate(content, context));
}

function copyUserTemplate(
  src: string,
  dest: string,
  context: Record<string, string>,
  install: InstallContext,
): void {
  const rendered = renderTemplate(readFileSync(src, 'utf-8'), context);
  const key = recordKey(install.projectDir, dest);
  if (existsSync(dest)) {
    // A file without the rig marker is the user's: leave it unless --force.
    if (!install.force && !isRigGenerated(dest)) return;
    const current = readFileSync(dest, 'utf-8');
    if (current !== rendered) {
      // Unchanged since install: replace silently. Edited or unrecorded: back up first.
      if (install.record.files[key] === sha256(current)) {
        install.report.replaced.push(key);
      } else {
        renameSync(dest, freeBackupPath(dest));
        install.report.backedUp.push(key);
      }
    }
  }
  writeFileSync(dest, rendered);
  install.record.files[key] = sha256(rendered);
}

function resolveNpxPath(exec?: ExecFn): string {
  const runExec: ExecFn = exec ?? ((cmd, opts) =>
    execSync(cmd, { encoding: 'utf-8', ...opts } as Parameters<typeof execSync>[1]) as string);
  try {
    const npxPath = runExec('command -v npx').trim();
    if (!npxPath) return 'npx tsx';
    const nodeBinDir = npxPath.replace(/\/npx$/, '');
    // Prepend node bin dir to PATH so npx/tsx can find node in restricted shells
    return `PATH="${nodeBinDir}:$PATH" ${npxPath} tsx`;
  } catch {
    return 'npx tsx';
  }
}

const SECRET_DENY_LIST = [
  'Read(**/secrets/**)',
  'Read(**/credentials/**)',
  'Read(**/*.pem)',
  'Read(**/*.key)',
  'Edit(**/secrets/**)',
  'Edit(**/credentials/**)',
  'Edit(**/*.pem)',
  'Edit(**/*.key)',
];

// Written by rig <=0.7.x. Claude Code's permission engine now treats Edit(path)
// as the umbrella rule covering all file-editing tools (Edit, Write,
// NotebookEdit), so a separate Write(path) deny rule is a redundant no-op that
// prints a startup warning. Stripped from existing settings.json on every
// rig init run so already-installed projects self-heal without manual edits.
const STALE_DENY_ENTRIES = [
  'Write(**/secrets/**)',
  'Write(**/credentials/**)',
  'Write(**/*.pem)',
  'Write(**/*.key)',
];

// Written by earlier rig versions under --broad-permissions. In project settings a
// Read rule with one leading slash is relative to the settings source
// (<project>/tmp/...), so these never matched the session cache; the
// two-slash (absolute) forms in REQUIRED_PERMISSIONS replace them. Only these
// exact strings are removed, so a user's own entries are never touched.
const STALE_ALLOW_ENTRIES = [
  'Read(/tmp/rig-session-*.json)',
  'Read(/private/tmp/rig-session-*.json)',
];

// Claude Code treats simple names as a list and other matchers as regexes.
function matcherReaches(matcher: unknown, tool: string): boolean {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  if (typeof matcher !== 'string') return false;
  if (/^[A-Za-z0-9_\- ,|]+$/.test(matcher)) {
    return matcher.split(/[|,]/).some(name => name.trim() === tool);
  }
  try {
    return new RegExp(matcher).test(tool);
  } catch {
    return false;
  }
}

// Earlier installs may use bare npx or a literal npx path from another machine.
const EARLIER_RIG_FAILURE_COMMAND =
  /^(?:npx|PATH="(\/[^"$`\\\n*?[{]*):\$PATH" \1\/npx) tsx "\$\{CLAUDE_PROJECT_DIR\}\/\.claude\/hooks\/scripts\/post-tool-use\.ts"$/;

function registerFailureHook(hooks: Record<string, unknown>, npxCommand: string): void {
  const command = `${npxCommand} "\${CLAUDE_PROJECT_DIR}/.claude/hooks/scripts/post-tool-use.ts"`;
  const groups = hooks.PostToolUseFailure ??= [];
  if (!Array.isArray(groups)) return;

  const isRigHook = (hook: Record<string, unknown> | null) =>
    hook?.type === 'command' && typeof hook.command === 'string' &&
    (hook.command === command || EARLIER_RIG_FAILURE_COMMAND.test(hook.command));
  const installed = groups.filter(group => Array.isArray(group?.hooks) &&
    matcherReaches(group.matcher, 'Bash') && group.hooks.some(isRigHook));
  if (!installed.length) {
    groups.push({ matcher: 'Bash', hooks: [{ type: 'command', command }] });
    return;
  }

  // Earlier init could append a plain group after a user customized the hook.
  // Remove only redundant groups that consist entirely of the generated fields.
  const plain = installed.filter(group => (group.matcher === '' || group.matcher === 'Bash') &&
    Object.keys(group).length === 2 && group.hooks.length === 1 && Object.keys(group.hooks[0]).length === 2);
  const keepPlain = installed.length === plain.length ? plain[0] : undefined;
  for (const group of installed) {
    if (plain.includes(group) && group !== keepPlain) {
      groups.splice(groups.indexOf(group), 1);
      continue;
    }
    const rigHooks = group.hooks.filter(isRigHook);
    for (const hook of rigHooks) hook.command = command;
    if (group.matcher === 'Bash') continue;

    if (group.hooks.length === rigHooks.length) {
      group.matcher = 'Bash';
    } else {
      // Narrow the rig hooks without changing when their siblings run.
      group.hooks = group.hooks.filter((hook: unknown) => !rigHooks.includes(hook));
      groups.push({ ...group, matcher: 'Bash', hooks: rigHooks });
    }
  }
}

function updateSettingsJson(claudeDir: string, npxCommand: string, rtkAvailable: boolean, broadPermissions: boolean): void {
  const settingsPath = join(claudeDir, 'settings.json');
  let settings: Record<string, unknown> = {};

  if (existsSync(settingsPath)) {
    settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
  }

  // ── Hooks ──

  if (!settings.hooks || typeof settings.hooks !== 'object') {
    settings.hooks = {};
  }
  const hooks = settings.hooks as Record<string, unknown[]>;

  const hookRegistrations: Record<string, string> = {
    PreToolUse: 'pre-tool-use.ts',
    PostToolUse: 'post-tool-use.ts',
    SessionStart: 'session-start.ts',
  };

  for (const [event, script] of Object.entries(hookRegistrations)) {
    if (!hooks[event]) {
      hooks[event] = [];
    }
    const entries = hooks[event] as Array<Record<string, unknown>>;
    // Quote the path so a CLAUDE_PROJECT_DIR containing spaces (e.g.
    // "/Users/.../Jerome Onboarding") doesn't split into multiple args.
    const hookScriptPath = `"\${CLAUDE_PROJECT_DIR}/.claude/hooks/scripts/${script}"`;
    const command = `${npxCommand} ${hookScriptPath}`;

    // Remove old-format entries (flat matcher+command without nested hooks array)
    let i = entries.length;
    while (i--) {
      const e = entries[i];
      if (
        typeof e === 'object' &&
        e !== null &&
        'command' in e &&
        typeof e.command === 'string' &&
        e.command.includes(script) &&
        !('hooks' in e)
      ) {
        entries.splice(i, 1);
      }
    }

    // Find existing new-format entry and update command, or add new
    let updated = false;
    for (const entry of entries) {
      if (
        typeof entry === 'object' &&
        entry !== null &&
        'hooks' in entry &&
        Array.isArray((entry as Record<string, unknown>).hooks)
      ) {
        const hookEntries = (entry as Record<string, unknown>).hooks as Array<Record<string, string>>;
        for (const h of hookEntries) {
          if (typeof h === 'object' && h.command?.includes(script)) {
            h.command = command;
            updated = true;
            break;
          }
        }
      }
      if (updated) break;
    }
    if (!updated) {
      entries.push({
        matcher: '',
        hooks: [{ type: 'command', command }],
      });
    }
  }

  registerFailureHook(hooks, npxCommand);

  // ── Permissions ──

  if (!settings.permissions || typeof settings.permissions !== 'object') {
    settings.permissions = { allow: [], deny: [] };
  }
  const permissions = settings.permissions as { allow: string[]; deny: string[] };
  if (!Array.isArray(permissions.allow)) permissions.allow = [];
  if (!Array.isArray(permissions.deny)) permissions.deny = [];

  // Allow entries are opt-in via --broad-permissions. Without the flag, only
  // the deny list is added. This lets users choose their own approval level
  // rather than having rig silently pre-authorize a broad set of operations.
  if (broadPermissions) {
    for (const entry of REQUIRED_PERMISSIONS) {
      if (!permissions.allow.includes(entry)) {
        permissions.allow.push(entry);
      }
    }
    // rtk: only when detected at init time
    if (rtkAvailable && !permissions.allow.includes('Bash(rtk:*)')) {
      permissions.allow.push('Bash(rtk:*)');
    }
    // Broad bash: pre-authorize common read-only shell ops to reduce prompts
    // when agents use absolute paths (required by Claude Code system prompt).
    for (const entry of BROAD_BASH_PERMISSIONS) {
      if (!permissions.allow.includes(entry)) {
        permissions.allow.push(entry);
      }
    }
  }

  // Default deny: secret file patterns
  for (const entry of SECRET_DENY_LIST) {
    if (!permissions.deny.includes(entry)) {
      permissions.deny.push(entry);
    }
  }

  // Migration: drop stale Write(**/...) deny entries from prior rig installs.
  permissions.deny = permissions.deny.filter((entry) => !STALE_DENY_ENTRIES.includes(entry));
  // Migration: drop the dead one-slash Read allow entries (any init run).
  permissions.allow = permissions.allow.filter((entry) => !STALE_ALLOW_ENTRIES.includes(entry));

  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
}
