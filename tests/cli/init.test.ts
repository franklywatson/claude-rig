import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { initCommand, hookImportBase, commentSafe, RigInstallPathError, RigSettingsError, readInstallRecord, removeShippedFile, sha256 } from '../../src/cli/init.js';
import { createHash } from 'node:crypto';
import type { ExecFn } from '../../src/session/environment.js';

describe('commentSafe', () => {
  it.each([
    ['/usr/local/bin/rtk', '/usr/local/bin/rtk'],
    ['my-project', 'my-project'],
    ['/opt/rtk*/bin/rtk', '/opt/rtk*\\/bin/rtk'],
    ['a*/b*/c', 'a*\\/b*\\/c'],
    ['line1\nline2', 'line1 line2'],
    ['a\r\n\r\nb', 'a b'],
    ['x*/\ny', 'x*\\/ y'],
  ])('commentSafe(%j) -> %j', (input, expected) => {
    expect(commentSafe(input)).toBe(expected);
  });
});

describe('initCommand', { timeout: 20000 }, () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'rig-test-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('creates .claude directory structure', async () => {
    await initCommand(tempDir, { force: false });
    expect(existsSync(join(tempDir, '.claude'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'hooks', 'scripts'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'skills'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'agents'))).toBe(true);
  });

  it('creates hook scripts', async () => {
    await initCommand(tempDir, { force: false });
    expect(existsSync(join(tempDir, '.claude', 'hooks', 'scripts', 'pre-tool-use.ts'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'hooks', 'scripts', 'post-tool-use.ts'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'hooks', 'scripts', 'session-start.ts'))).toBe(true);
  });

  it('creates skill directories from templates', async () => {
    await initCommand(tempDir, { force: false });
    expect(existsSync(join(tempDir, '.claude', 'skills', 'brain-plus', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'skills', 'plan-plus', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'skills', 'tdd-plus', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'skills', 'verify-plus', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'skills', 'review-plus', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'skills', 'verify-harness', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'skills', 'savings', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'skills', 'sdd-plus', 'SKILL.md'))).toBe(true);
  });

  it('creates scout agent definition', async () => {
    await initCommand(tempDir, { force: false });
    expect(existsSync(join(tempDir, '.claude', 'agents', 'scout.md'))).toBe(true);
  });

  it('creates typed agent definitions', async () => {
    await initCommand(tempDir, { force: false });
    expect(existsSync(join(tempDir, '.claude', 'agents', 'code-reviewer.md'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'agents', 'spec-reviewer.md'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'agents', 'implementer.md'))).toBe(true);
  });

  it('updates unmodified rig-installed agents without --force', async () => {
    await initCommand(tempDir, { force: false });
    const agentPath = join(tempDir, '.claude', 'agents', 'code-reviewer.md');
    writeFileSync(agentPath, '<!-- rig-generated -->\n# old agent content\n');
    await initCommand(tempDir, { force: false });
    const content = readFileSync(agentPath, 'utf-8');
    expect(content).toContain('Senior Code Reviewer');
  });

  it('preserves user-modified agent files without --force', async () => {
    await initCommand(tempDir, { force: false });
    const agentPath = join(tempDir, '.claude', 'agents', 'implementer.md');
    writeFileSync(agentPath, '# My custom implementer\n');
    await initCommand(tempDir, { force: false });
    expect(readFileSync(agentPath, 'utf-8')).toBe('# My custom implementer\n');
  });

  it('installs agent-loops reference into loop-design and gated-plan', async () => {
    await initCommand(tempDir, { force: false });
    expect(existsSync(join(tempDir, '.claude', 'skills', 'loop-design', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'skills', 'gated-plan', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'skills', 'loop-design', 'references', 'agent-loops.md'))).toBe(true);
    expect(existsSync(join(tempDir, '.claude', 'skills', 'gated-plan', 'references', 'agent-loops.md'))).toBe(true);
  });

  it('installs brain-plus and plan-plus as redirect stubs without a reference copy', async () => {
    await initCommand(tempDir, { force: false });
    const brain = readFileSync(join(tempDir, '.claude', 'skills', 'brain-plus', 'SKILL.md'), 'utf-8');
    const plan = readFileSync(join(tempDir, '.claude', 'skills', 'plan-plus', 'SKILL.md'), 'utf-8');
    expect(brain).toContain('loop-design');
    expect(brain).not.toContain('## Procedure');
    expect(plan).toContain('gated-plan');
    expect(plan).not.toContain('## Procedure');
    expect(existsSync(join(tempDir, '.claude', 'skills', 'brain-plus', 'references', 'agent-loops.md'))).toBe(false);
  });

  it('backs up an edited pre-existing brain-plus skill before the stub lands', async () => {
    const skillPath = join(tempDir, '.claude', 'skills', 'brain-plus', 'SKILL.md');
    mkdirSync(join(tempDir, '.claude', 'skills', 'brain-plus'), { recursive: true });
    const edited = '<!-- rig-generated -->\n# my customised brain+\n';
    writeFileSync(skillPath, edited);
    const report = await initCommand(tempDir, { force: false });
    expect(readFileSync(skillPath + '.rig-backup', 'utf-8')).toBe(edited);
    expect(readFileSync(skillPath, 'utf-8')).toContain('loop-design');
    expect(report.backedUp).toContain('.claude/skills/brain-plus/SKILL.md');
  });

  it('creates .harness.yaml with defaults', async () => {
    await initCommand(tempDir, { force: false });
    const configPath = join(tempDir, '.harness.yaml');
    expect(existsSync(configPath)).toBe(true);
    const content = readFileSync(configPath, 'utf-8');
    expect(content).toContain('tool_routing');
    expect(content).toContain('constitutional');
    expect(content).toContain('stale_tests');
    expect(content).toContain('jcodemunch_divert:');
    expect(content).toContain('jcodemunch_divert_outline_bytes:');
  });

  it('creates graphify-out directory but no placeholder graph.json', async () => {
    await initCommand(tempDir, { force: false });
    const graphifyDir = join(tempDir, 'graphify-out');
    expect(existsSync(graphifyDir)).toBe(true);
    const graphPath = join(graphifyDir, 'graph.json');
    expect(existsSync(graphPath)).toBe(false);
  });

  it('does not overwrite existing graphify graph.json', async () => {
    // Simulate a real graph already built by graphify
    const graphifyDir = join(tempDir, 'graphify-out');
    mkdirSync(graphifyDir, { recursive: true });
    const realGraph = { nodes: [{ id: 'a' }], links: [{ source: 'a', target: 'b' }] };
    writeFileSync(join(graphifyDir, 'graph.json'), JSON.stringify(realGraph));

    await initCommand(tempDir, { force: false });

    const content = readFileSync(join(graphifyDir, 'graph.json'), 'utf-8');
    const parsed = JSON.parse(content);
    expect(parsed).toEqual(realGraph);
  });

  it('does not overwrite existing files without --force', async () => {
    await initCommand(tempDir, { force: false });
    // Modify a file by appending custom content and removing the rig marker
    // (simulating a user who customized the skill)
    const skillPath = join(tempDir, '.claude', 'skills', 'brain-plus', 'SKILL.md');
    const original = readFileSync(skillPath, 'utf-8');
    const customized = original.replace('<!-- rig-generated -->', '') + '\n# Custom addition\n';
    writeFileSync(skillPath, customized);

    // Re-run init
    await initCommand(tempDir, { force: false });

    // Should NOT have overwritten user-modified content
    const after = readFileSync(skillPath, 'utf-8');
    expect(after).toContain('Custom addition');
  });

  it('overwrites existing files with --force', async () => {
    await initCommand(tempDir, { force: false });
    const skillPath = join(tempDir, '.claude', 'skills', 'brain-plus', 'SKILL.md');
    writeFileSync(skillPath, 'overwritten');

    await initCommand(tempDir, { force: true });

    const after = readFileSync(skillPath, 'utf-8');
    expect(after).not.toBe('overwritten');
    expect(after).toContain('brain+');
  });

  it('preserves a customized .harness.yaml on --force (documented contract)', async () => {
    // getting-started.md: --force "overwrites existing hook and skill
    // templates but preserves your .harness.yaml config". Enforcement
    // settings are user policy — a template refresh must never reset them.
    await initCommand(tempDir, { force: false });
    const configPath = join(tempDir, '.harness.yaml');
    const customized = readFileSync(configPath, 'utf-8').replace(
      'native_grep: advise',
      'native_grep: block',
    );
    writeFileSync(configPath, customized);

    await initCommand(tempDir, { force: true });

    expect(readFileSync(configPath, 'utf-8')).toContain('native_grep: block');
  });

  it('updates settings.json with hook registrations', async () => {
    // Create a minimal settings.json (need .claude dir first)
    const claudeDir = join(tempDir, '.claude');
    mkdirSync(claudeDir, { recursive: true });
    const settingsPath = join(claudeDir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({}));

    await initCommand(tempDir, { force: false });

    const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    expect(settings.hooks).toBeDefined();
    expect(settings.hooks.PreToolUse).toBeDefined();
    expect(settings.hooks.PostToolUse).toBeDefined();
    expect(settings.hooks.SessionStart).toBeDefined();
  });

  it('writes hook entries in correct Claude Code format', async () => {
    const claudeDir = join(tempDir, '.claude');
    mkdirSync(claudeDir, { recursive: true });
    const settingsPath = join(claudeDir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({}));

    await initCommand(tempDir, { force: false });

    const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));

    // Each hook event should be an array of matcher+hooks entries
    for (const event of ['PreToolUse', 'PostToolUse', 'SessionStart']) {
      const entries = settings.hooks[event];
      expect(Array.isArray(entries)).toBe(true);
      expect(entries.length).toBeGreaterThan(0);

      const entry = entries[0];
      expect(entry).toHaveProperty('matcher');
      expect(entry).toHaveProperty('hooks');
      expect(Array.isArray(entry.hooks)).toBe(true);

      const hook = entry.hooks[0];
      expect(hook).toHaveProperty('type', 'command');
      expect(hook).toHaveProperty('command');
      expect(hook.command).toContain('.claude/hooks/scripts/');
    }
  });

  it('quotes ${CLAUDE_PROJECT_DIR} path in hook commands so spaces do not break shell parsing', async () => {
    // Regression: when CLAUDE_PROJECT_DIR contains a space (e.g.,
    // "/Users/.../Jerome Onboarding"), unquoted shell interpolation splits
    // the path at the space and Node ESM reports
    //   ERR_MODULE_NOT_FOUND: Cannot find module '/Users/.../Jerome'
    // The fix is to wrap the path in double quotes in the generated command.
    const claudeDir = join(tempDir, '.claude');
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({}));

    await initCommand(tempDir, { force: false });

    const settings = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf-8'));
    for (const [event, script] of [
      ['PreToolUse', 'pre-tool-use.ts'],
      ['PostToolUse', 'post-tool-use.ts'],
      ['SessionStart', 'session-start.ts'],
    ] as const) {
      const cmd: string = settings.hooks[event][0].hooks[0].command;
      const quotedPath = `"\${CLAUDE_PROJECT_DIR}/.claude/hooks/scripts/${script}"`;
      expect(cmd).toContain(quotedPath);
      // Negative assertion: the unquoted form must NOT appear elsewhere in the command
      const unquotedPath = `\${CLAUDE_PROJECT_DIR}/.claude/hooks/scripts/${script}`;
      const occurrences = cmd.split(unquotedPath).length - 1;
      // The quoted form contains the unquoted as a substring, so 1 occurrence is expected
      expect(occurrences).toBe(1);
    }
  });

  it('preserves existing settings when adding hooks', async () => {
    const claudeDir = join(tempDir, '.claude');
    mkdirSync(claudeDir, { recursive: true });
    const settingsPath = join(claudeDir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ permissions: { allow: ['Bash'] } }));

    await initCommand(tempDir, { force: false });

    const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    expect(settings.permissions.allow).toContain('Bash');
    expect(settings.hooks.PreToolUse[0].hooks[0].type).toBe('command');
  });

  it('does not duplicate hook entries on re-init', async () => {
    const claudeDir = join(tempDir, '.claude');
    mkdirSync(claudeDir, { recursive: true });
    const settingsPath = join(claudeDir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({}));

    await initCommand(tempDir, { force: false });
    await initCommand(tempDir, { force: false });

    const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    expect(settings.hooks.PreToolUse.length).toBe(1);
    expect(settings.hooks.PostToolUse.length).toBe(1);
    expect(settings.hooks.SessionStart.length).toBe(1);
  }, 20000);

  describe('PostToolUseFailure registration', () => {
    const script = '"${CLAUDE_PROJECT_DIR}/.claude/hooks/scripts/post-tool-use.ts"';
    const command = `npx tsx ${script}`;
    const old = `PATH="/old/node/bin:$PATH" /old/node/bin/npx tsx ${script}`;
    const exec: ExecFn = () => '';
    function seed(groups: unknown) {
      mkdirSync(join(tempDir, '.claude'), { recursive: true });
      writeFileSync(join(tempDir, '.claude/settings.json'), JSON.stringify({ hooks: { PostToolUseFailure: groups } }));
    }
    function groups() {
      return JSON.parse(readFileSync(join(tempDir, '.claude/settings.json'), 'utf8')).hooks.PostToolUseFailure;
    }

    it('installs one Bash hook alongside user entries across re-init and force', async () => {
      const userGroups = [
        ...['Edit|Write', '^Read$', '['].map(matcher => ({ matcher, hooks: [{ type: 'command', command: old }] })),
        { matcher: '', hooks: [
          { type: 'command', command: 'npx tsx ./team/post-tool-use.ts' },
          { type: 'command', command: `${command} --notify` },
          { type: 'command', command: `PATH="$HOME/bin:$PATH" $HOME/bin/npx tsx ${script}` },
          ...[
            'npx tsx "$HOME/.claude/hooks/scripts/post-tool-use.ts"',
            'npx tsx "${CLAUDE_PROJECT_DIR}/packages/api/.claude/hooks/scripts/post-tool-use.ts"',
            'npx tsx "${CLAUDE_PROJECT_DIR}/.claude/hooks/scripts/post-tool-use.ts.bak"',
            'npx tsx .claude/hooks/scripts/post-tool-use.ts',
            `env TEAM_LOG=1 ${command}`, `./team/wrap.sh ${script} --notify`,
            `PATH="/opt/node/bin:$PATH" /other/bin/npx tsx ${script}`,
            `PATH="/opt/node-*/bin:$PATH" /opt/node-*/bin/npx tsx ${script}`,
          ].map(command => ({ type: 'command', command })),
          { type: 'prompt', command },
        ] },
        { matcher: 'Edit', command: 'npx tsx ./team/post-tool-use.ts' },
      ];
      seed(userGroups);
      for (const force of [false, false, true]) {
        await initCommand(tempDir, { force, exec });
        expect(groups()).toEqual([...userGroups, { matcher: 'Bash', hooks: [{ type: 'command', command }] }]);
      }
      const nonArray = { matcher: 'Edit', command: 'custom.sh' };
      seed(nonArray);
      await initCommand(tempDir, { force: false, exec });
      expect(groups()).toEqual(nonArray);
    });

    it('refreshes the launcher once and preserves hook options and sibling matchers', async () => {
      const sibling = { type: 'command', command: 'notify.sh' };
      const rig = { type: 'command', command: old, timeout: 30, if: 'Bash(npm *)' };
      const plainCopy = { matcher: '', hooks: [{ type: 'command', command }] };
      for (const matcher of [undefined, '', '*', 'Edit|Bash', 'Read, Bash', '^Ba.*', 'Bash']) {
        const customized = { matcher, hooks: [sibling, rig] };
        // #242 could append a plain group when the user's hook had a timeout.
        seed(matcher === 'Bash' ? [plainCopy, customized] : [customized, plainCopy]);
        await initCommand(tempDir, { force: false, exec });
        const expected = matcher === 'Bash'
          ? [{ matcher, hooks: [sibling, { ...rig, command }] }]
          : [{ matcher, hooks: [sibling] }, { matcher: 'Bash', hooks: [{ ...rig, command }] }];
        expect(groups(), String(matcher)).toEqual(expected);
        await initCommand(tempDir, { force: true, exec });
        expect(groups(), String(matcher)).toEqual(expected);
      }
      const priorLauncher = `PATH="/c/Program Files/nodejs:$PATH" /c/Program Files/nodejs/npx tsx ${script}`;
      const other = { type: 'command', command: priorLauncher, if: 'Bash(go *)', shell: 'bash', async: true };
      seed([{ matcher: '*', hooks: [sibling, rig] }, { matcher: '', hooks: [other] }, plainCopy]);
      for (const force of [false, true]) {
        await initCommand(tempDir, { force, exec });
        expect(groups()).toEqual([
          { matcher: '*', hooks: [sibling] },
          { matcher: 'Bash', hooks: [{ ...other, command }] },
          { matcher: 'Bash', hooks: [{ ...rig, command }] },
        ]);
      }
    });
  });

  it('creates verify-harness skill', async () => {
    await initCommand(tempDir, { force: false });
    expect(existsSync(join(tempDir, '.claude', 'skills', 'verify-harness', 'SKILL.md'))).toBe(true);
  });

  it('generates hook scripts that import from rig dist via dynamic import()', async () => {
    await initCommand(tempDir, { force: false });

    const hooksDir = join(tempDir, '.claude', 'hooks', 'scripts');
    for (const hookFile of ['pre-tool-use.ts', 'post-tool-use.ts', 'session-start.ts']) {
      const content = readFileSync(join(hooksDir, hookFile), 'utf-8');
      // Should use dynamic import() for ESM compatibility across Node versions
      expect(content).toMatch(/await import\(/);
      // Should NOT use createRequire (breaks with ESM in some Node versions)
      expect(content).not.toContain('createRequire');
    }
  });

  it('uses file URLs for every generated hook import', async () => {
    await initCommand(tempDir, { force: false });

    const hooksDir = join(tempDir, '.claude', 'hooks', 'scripts');
    for (const hook of ['pre-tool-use.ts', 'post-tool-use.ts', 'session-start.ts']) {
      const content = readFileSync(join(hooksDir, hook), 'utf-8');
      const imports = [...content.matchAll(/await import\('([^']+)'\)/g)];
      expect(imports.length).toBeGreaterThan(0);
      for (const [, specifier] of imports) {
        expect(specifier).toMatch(/^file:\/\//);
        expect(specifier).not.toContain('\\');
        expect(specifier).toMatch(/\.js$/);
      }
    }
  });

  it('renders an import base that survives a single-quoted string', () => {
    // Characters that broke the generated import on some install paths
    const dir = resolve("/opt/it's a rig/we#ird 100%/what?/dist");
    const base = hookImportBase(dir);
    expect(base).toMatch(/^file:\/\//);
    expect(base).not.toMatch(/['\\ #?]/);
    expect(fileURLToPath(base)).toBe(dir);
  });

  it('renders an import base that is importable under a path with a space and %', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rig sp%ace-'));
    try {
      mkdirSync(join(root, 'dist'), { recursive: true });
      writeFileSync(join(root, 'dist', 'm.js'), 'export const ok = 1;\n');
      const mod = await import(`${hookImportBase(join(root, 'dist'))}/m.js`);
      expect(mod.ok).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses to generate hooks when rig\'s dist path contains "?", writing nothing', async () => {
    // tsx decodes the %3F of the rendered file URL back into a query string, so
    // hooks generated for such an install would silently fail open.
    const badDist = '/opt/qu?est/rig/dist';
    await expect(initCommand(tempDir, { force: false, rigDistDir: badDist }))
      .rejects.toThrow(badDist);
    await expect(initCommand(tempDir, { force: false, rigDistDir: badDist }))
      .rejects.toThrow(/without a "\?"/);
    // A dedicated type, so the CLI can print it as one line and leave every
    // other init error with its stack trace.
    await expect(initCommand(tempDir, { force: false, rigDistDir: badDist }))
      .rejects.toBeInstanceOf(RigInstallPathError);
    // Rejected before any file or directory is written.
    expect(readdirSync(tempDir)).toEqual([]);
  });

  it('renders hooks against an injected dist path that has no "?"', async () => {
    const goodDist = '/opt/rig install/dist';
    await initCommand(tempDir, { force: false, rigDistDir: goodDist });
    const hook = readFileSync(join(tempDir, '.claude', 'hooks', 'scripts', 'pre-tool-use.ts'), 'utf-8');
    expect(hook).toContain(hookImportBase(goodDist));
  });

  it('generates hook scripts that use constructors with cwd, not load/save', async () => {
    await initCommand(tempDir, { force: false });

    const hooksDir = join(tempDir, '.claude', 'hooks', 'scripts');
    for (const hookFile of ['pre-tool-use.ts', 'post-tool-use.ts', 'session-start.ts']) {
      const content = readFileSync(join(hooksDir, hookFile), 'utf-8');
      // Must NOT call static load() or instance save()
      expect(content).not.toContain('SessionCache.load()');
      expect(content).not.toContain('FileTracker.load()');
      expect(content).not.toContain('cache.save()');
      // Must use constructors with cwd and session_id
      expect(content).toContain('new SessionCache(cwd, input.session_id)');
    }
  });

  it('generates hook scripts that read input from stdin, not argv', async () => {
    await initCommand(tempDir, { force: false });

    const hooksDir = join(tempDir, '.claude', 'hooks', 'scripts');
    for (const hookFile of ['pre-tool-use.ts', 'post-tool-use.ts']) {
      const content = readFileSync(join(hooksDir, hookFile), 'utf-8');
      expect(content).not.toContain('process.argv[2]');
      expect(content).toMatch(/stdin/);
    }
  });

  it('pairs updatedInput with permissionDecision:"allow" for auto-approved rewrites', async () => {
    // An rtk Allow (exit 0) rewrite is emitted with permissionDecision:"allow".
    // rtk Ask/Default (exit 3) and python-env rewrites omit it, so Claude Code's
    // own permission rules decide (see the autoAllow ternary in the template).
    // The generated wrapper must emit both fields together in the allow branch.
    await initCommand(tempDir, { force: false });
    const content = readFileSync(join(tempDir, '.claude', 'hooks', 'scripts', 'pre-tool-use.ts'), 'utf-8');
    expect(content).toMatch(/permissionDecision:\s*['"]allow['"]/);
    expect(content).toContain('updatedInput');
  });

  it('generates pre-tool-use hook that only exits 2 for block-level results, not advisories', async () => {
    await initCommand(tempDir, { force: false });

    const content = readFileSync(join(tempDir, '.claude', 'hooks', 'scripts', 'pre-tool-use.ts'), 'utf-8');
    // Severity must come from the structured result's level — never from
    // sniffing the message text for a '[BLOCK]' prefix, which can appear
    // legitimately inside advisory messages.
    expect(content).toContain("result.level === 'block'");
    expect(content).not.toContain("startsWith('[BLOCK]')");
    // Exit 2 must be conditional, not unconditional
    expect(content).not.toMatch(/process\.exit\(2\)\s*;\s*\n\s*\}/);
    // Final fallback must be exit 0
    expect(content).toContain('process.exit(0)');
  });

  it('generates pre-tool-use hook that emits advisories as additionalContext', async () => {
    await initCommand(tempDir, { force: false });

    const content = readFileSync(join(tempDir, '.claude', 'hooks', 'scripts', 'pre-tool-use.ts'), 'utf-8');
    // Advisories must reach the agent via the hookSpecificOutput JSON channel,
    // not plain text on exit 0 (which only the human UI sees).
    expect(content).toContain('additionalContext');
    expect(content).toContain("hookEventName: 'PreToolUse'");
  });

  it('generates post-tool-use hook that emits advisories as additionalContext and exits 2 only for BLOCK', async () => {
    await initCommand(tempDir, { force: false });

    const content = readFileSync(join(tempDir, '.claude', 'hooks', 'scripts', 'post-tool-use.ts'), 'utf-8');
    expect(content).toContain('additionalContext');
    expect(content).toContain("hookEventName: isFailure ? 'PostToolUseFailure' : 'PostToolUse'");
    // Exit 2 must be gated on the structured result level, never on message
    // text (which can embed the literal '[BLOCK]' from tool output)
    expect(content).toContain("result.level === 'block'");
    expect(content).not.toContain("includes('[BLOCK]')");
    expect(content).toContain('process.exit(2)');
    // Final fallback must be exit 0
    expect(content).toContain('process.exit(0)');
  });

  it('generates hook scripts with error handling for malformed input', async () => {
    await initCommand(tempDir, { force: false });

    const hooksDir = join(tempDir, '.claude', 'hooks', 'scripts');
    for (const hookFile of ['pre-tool-use.ts', 'post-tool-use.ts']) {
      const content = readFileSync(join(hooksDir, hookFile), 'utf-8');
      // Must have try/catch around JSON.parse
      expect(content).toContain('JSON.parse');
      expect(content).toMatch(/try\s*\{[\s\S]*?JSON\.parse/);
      // Must catch config load failures
      expect(content).toMatch(/\.catch/);
    }
  });

  it('generates session-start hook with error handling', async () => {
    await initCommand(tempDir, { force: false });

    const content = readFileSync(join(tempDir, '.claude', 'hooks', 'scripts', 'session-start.ts'), 'utf-8');
    // Must catch handleSessionStart failures
    expect(content).toMatch(/\.catch/);
    // Catch block must exit 0 (don't block the session)
    expect(content).toMatch(/catch.*\n.*process\.exit\(0\)/s);
  });

  describe('hook registration recognition (#276)', () => {
    const exec: ExecFn = () => '';
    const D = '$' + '{CLAUDE_PROJECT_DIR}';
    const scriptArg = (s: string) => `"${D}/.claude/hooks/scripts/${s}"`;
    const rigCmd = (s: string) => `npx tsx ${scriptArg(s)}`;
    const read = () => JSON.parse(readFileSync(join(tempDir, '.claude/settings.json'), 'utf8')).hooks;
    const seed = (hooks: unknown) => {
      mkdirSync(join(tempDir, '.claude'), { recursive: true });
      writeFileSync(join(tempDir, '.claude/settings.json'), JSON.stringify({ hooks }));
    };

    it('keeps a same-basename team hook in another directory and still adds rig', async () => {
      const team = { matcher: 'Edit', hooks: [{ type: 'command', command: 'npx tsx ./team/post-tool-use.ts' }] };
      const flatTeam = { matcher: 'Edit', command: 'node ./team/pre-tool-use.ts' };
      seed({ PostToolUse: [team], PreToolUse: [flatTeam], SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: 'sh ./team/session-start.ts' }] }] });
      for (let i = 0; i < 2; i++) {
        await initCommand(tempDir, { force: false, exec });
        const hooks = read();
        expect(hooks.PostToolUse).toEqual([team, { matcher: '', hooks: [{ type: 'command', command: rigCmd('post-tool-use.ts') }] }]);
        expect(hooks.PreToolUse).toEqual([flatTeam, { matcher: '', hooks: [{ type: 'command', command: rigCmd('pre-tool-use.ts') }] }]);
        expect(hooks.SessionStart).toHaveLength(2);
      }
    });

    it('migrates earlier rig launcher forms in place', async () => {
      const old = (s: string) => `PATH="/old/node/bin:$PATH" /old/node/bin/npx tsx ${scriptArg(s)}`;
      seed({
        PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: old('pre-tool-use.ts') }] }],
        PostToolUse: [{ matcher: '', command: 'npx tsx .claude/hooks/scripts/post-tool-use.ts' }],
        SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: old('session-start.ts') }] }],
      });
      await initCommand(tempDir, { force: false, exec });
      const hooks = read();
      for (const [event, s] of [['PreToolUse', 'pre-tool-use.ts'], ['PostToolUse', 'post-tool-use.ts'], ['SessionStart', 'session-start.ts']]) {
        expect(hooks[event], event).toEqual([{ matcher: '', hooks: [{ type: 'command', command: rigCmd(s) }] }]);
      }
    });
  });

  describe('npx path quoting (#278)', () => {
    const D = '$' + '{CLAUDE_PROJECT_DIR}';
    function stubNpx(dirName: string): string {
      const bin = join(tempDir, dirName, 'bin');
      mkdirSync(bin, { recursive: true });
      const npx = join(bin, 'npx');
      writeFileSync(npx, '#!/bin/sh\necho "ran:$*"\n');
      chmodSync(npx, 0o755);
      return npx;
    }
    const execFor = (npx: string): ExecFn => (cmd) => (cmd === 'command -v npx' ? `${npx}\n` : '');
    const readHooks = () => JSON.parse(readFileSync(join(tempDir, '.claude/settings.json'), 'utf8')).hooks;
    const allCommands = (hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>) =>
      Object.values(hooks).flatMap(groups => groups.flatMap(g => g.hooks.map(h => h.command)));

    it.each(['node with space', "it's node"])('generated commands run when node lives in "%s"', async (dirName) => {
      const npx = stubNpx(dirName);
      await initCommand(tempDir, { force: false, exec: execFor(npx) });
      const commands = allCommands(readHooks());
      expect(commands).toHaveLength(4); // pre, post, session-start, failure
      for (const command of commands) {
        const res = spawnSync('sh', ['-c', command], { env: { ...process.env, CLAUDE_PROJECT_DIR: tempDir }, encoding: 'utf8' });
        expect(res.status, `${command}\n${res.stderr}`).toBe(0);
        expect(res.stdout).toContain('ran:tsx ');
      }
    });

    it('upgrades an earlier unquoted command in place without duplicating', async () => {
      const npx = stubNpx('node with space');
      const bin = join(tempDir, 'node with space', 'bin');
      const unquoted = (s: string) => `PATH="${bin}:$PATH" ${npx} tsx "${D}/.claude/hooks/scripts/${s}"`;
      mkdirSync(join(tempDir, '.claude'), { recursive: true });
      writeFileSync(join(tempDir, '.claude/settings.json'), JSON.stringify({ hooks: {
        PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: unquoted('pre-tool-use.ts') }] }],
        PostToolUse: [{ matcher: '', hooks: [{ type: 'command', command: unquoted('post-tool-use.ts') }] }],
        PostToolUseFailure: [{ matcher: 'Bash', hooks: [{ type: 'command', command: unquoted('post-tool-use.ts') }] }],
      } }));
      for (let i = 0; i < 2; i++) {
        await initCommand(tempDir, { force: false, exec: execFor(npx) });
        const hooks = readHooks();
        expect(hooks.PreToolUse).toHaveLength(1);
        expect(hooks.PostToolUse).toHaveLength(1);
        expect(hooks.PostToolUseFailure).toHaveLength(1);
        for (const command of allCommands(hooks)) expect(command).toContain(`'${npx}' tsx`);
      }
    });
  });

  describe('invalid .claude/settings.json (#280)', () => {
    const exec: ExecFn = () => '';
    it.each([['invalid JSON', '{ "hooks": {},\n}'], ['an array', '[]'], ['null', 'null'], ['empty file', '']])(
      'rejects %s before writing anything', async (_label, content) => {
        mkdirSync(join(tempDir, '.claude'), { recursive: true });
        const settingsPath = join(tempDir, '.claude', 'settings.json');
        writeFileSync(settingsPath, content);

        const err = await initCommand(tempDir, { force: false, exec }).then(() => null, (e: unknown) => e);

        expect(err).toBeInstanceOf(RigSettingsError);
        expect((err as Error).message).toContain(settingsPath);
        expect((err as Error).message).toMatch(/nothing was changed/i);
        expect((err as Error).message).not.toContain('\n');
        expect(readFileSync(settingsPath, 'utf8')).toBe(content);
        expect(readdirSync(join(tempDir, '.claude'))).toEqual(['settings.json']);
        expect(readdirSync(tempDir).sort()).toEqual(['.claude']);
      });
  });

  describe('legacy .claude/hooks/ cleanup', () => {
    const quickExec: ExecFn = () => '';
    const earlierHeader = (name: string) =>
      `#!/usr/bin/env node\n/**\n * rig: ${name} hook\n * Project: demo\n * Generated: 2026-03-01\n *\n * Config: .harness.yaml\n */\nimport { x } from 'rig/y.js';\n`;
    const watermarked = (name: string) =>
      `#!/usr/bin/env node\n/**\n * @rig-generated\n * rig: ${name} hook\n * Project: demo\n */\nimport { createRequire } from 'node:module';\n`;
    const handWritten = `#!/usr/bin/env node\n// Team hook: blocks force pushes\nimport { execSync } from 'node:child_process';\nexecSync('true');\n`;

    it('migrates away genuine old generated hooks (earlier header and watermark)', async () => {
      await initCommand(tempDir, { force: false, exec: quickExec });
      const oldDir = join(tempDir, '.claude', 'hooks');
      writeFileSync(join(oldDir, 'pre-tool-use.ts'), earlierHeader('PreToolUse'));
      writeFileSync(join(oldDir, 'post-tool-use.ts'), watermarked('PostToolUse'));
      writeFileSync(join(oldDir, 'session-start.ts'), earlierHeader('SessionStart'));

      await initCommand(tempDir, { force: false, exec: quickExec });

      for (const f of ['pre-tool-use.ts', 'post-tool-use.ts', 'session-start.ts']) {
        expect(existsSync(join(oldDir, f)), f).toBe(false);
      }
      expect(existsSync(join(oldDir, 'scripts', 'pre-tool-use.ts'))).toBe(true);
    });

    it('keeps hand-written files with the same names and reports them', async () => {
      await initCommand(tempDir, { force: false, exec: quickExec });
      const oldDir = join(tempDir, '.claude', 'hooks');
      for (const f of ['pre-tool-use.ts', 'post-tool-use.ts', 'session-start.ts']) {
        writeFileSync(join(oldDir, f), handWritten);
      }
      const lines: string[] = [];
      const orig = console.log;
      console.log = (...a: unknown[]) => { lines.push(a.join(' ')); };
      try {
        await initCommand(tempDir, { force: false, exec: quickExec });
      } finally {
        console.log = orig;
      }

      for (const f of ['pre-tool-use.ts', 'post-tool-use.ts', 'session-start.ts']) {
        expect(readFileSync(join(oldDir, f), 'utf-8'), f).toBe(handWritten);
      }
      expect(lines.join('\n')).toContain(join(oldDir, 'pre-tool-use.ts'));
      expect(lines.join('\n')).toMatch(/not generated by rig/);
    });
  });

  it('overwrites stale hook scripts without --force', async () => {
    // First init
    await initCommand(tempDir, { force: false });

    // Simulate stale artifact: replace hook content with outdated code
    const hookPath = join(tempDir, '.claude', 'hooks', 'scripts', 'session-start.ts');
    const staleContent = `#!/usr/bin/env node
console.log('stale old hook');
`;
    writeFileSync(hookPath, staleContent);

    // Re-init without --force should overwrite the stale file
    await initCommand(tempDir, { force: false });

    const content = readFileSync(hookPath, 'utf-8');
    expect(content).toContain('await import(');
    expect(content).toContain('@rig-generated');
    expect(content).not.toContain('stale old hook');
  });

  it('updates unmodified rig-installed skills without --force', async () => {
    await initCommand(tempDir, { force: false });

    // Simulate a stale rig-installed skill that still has the rig watermark:
    // the content differs from the current template but still has the marker.
    const skillPath = join(tempDir, '.claude', 'skills', 'savings', 'SKILL.md');
    writeFileSync(skillPath, '<!-- rig-generated -->\n# old savings skill content\n');

    // Re-init without --force — should update because the file still has the marker
    await initCommand(tempDir, { force: false });

    const content = readFileSync(skillPath, 'utf-8');
    expect(content).toContain('savings');
    expect(content).toContain('rtk gain');
    expect(content).not.toBe('<!-- rig-generated -->\n# old savings skill content\n');
  });

  it('preserves user-modified skill files without --force', async () => {
    await initCommand(tempDir, { force: false });

    const skillPath = join(tempDir, '.claude', 'skills', 'brain-plus', 'SKILL.md');
    writeFileSync(skillPath, '# My custom brain skill\n');

    await initCommand(tempDir, { force: false });

    const content = readFileSync(skillPath, 'utf-8');
    expect(content).toBe('# My custom brain skill\n');
  });

  it('generates hook scripts with @rig-generated marker', async () => {
    await initCommand(tempDir, { force: false });

    const hooksDir = join(tempDir, '.claude', 'hooks', 'scripts');
    for (const hookFile of ['pre-tool-use.ts', 'post-tool-use.ts', 'session-start.ts']) {
      const content = readFileSync(join(hooksDir, hookFile), 'utf-8');
      expect(content).toContain('@rig-generated');
    }
  });

  it('migrates old flat-format hook entries to nested format', async () => {
    const claudeDir = join(tempDir, '.claude');
    mkdirSync(claudeDir, { recursive: true });
    const settingsPath = join(claudeDir, 'settings.json');
    // Simulate old-format settings.json (pre-fix)
    writeFileSync(settingsPath, JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: '', command: 'npx tsx .claude/hooks/scripts/pre-tool-use.ts' }],
        PostToolUse: [{ matcher: '', command: 'npx tsx .claude/hooks/scripts/post-tool-use.ts' }],
        SessionStart: [{ matcher: '', command: 'npx tsx .claude/hooks/scripts/session-start.ts' }],
      },
    }));

    await initCommand(tempDir, { force: false });

    const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
    for (const event of ['PreToolUse', 'PostToolUse', 'SessionStart']) {
      const entries = settings.hooks[event];
      // Old flat entry should be removed, replaced by single new-format entry
      expect(entries.length).toBe(1);
      expect(entries[0]).toHaveProperty('hooks');
      expect(entries[0].hooks[0].type).toBe('command');
      // No flat-format entries should remain
      expect(entries.some((e: Record<string, unknown>) => 'command' in e && !('hooks' in e))).toBe(false);
    }
  });

  describe('environment-aware context', () => {
    it('sets RTK_PATH when rtk is available', async () => {
      const exec: ExecFn = (cmd: string) => {
        if (cmd === 'which rtk') return '/usr/local/bin/rtk\n';
        if (cmd === 'which jcodemunch') throw new Error('not found');
        return '';
      };
      await initCommand(tempDir, { force: false, exec });

      const hooksDir = join(tempDir, '.claude', 'hooks', 'scripts');
      for (const hookFile of ['pre-tool-use.ts', 'session-start.ts']) {
        const content = readFileSync(join(hooksDir, hookFile), 'utf-8');
        expect(content).toContain('/usr/local/bin/rtk');
      }
    });

    it('generates parsable hooks, with the path still shown, when the rtk path contains "*/"', async () => {
      const rtkPath = '/opt/rtk*/bin/rtk';
      const exec: ExecFn = (cmd: string) => {
        if (cmd === 'which rtk') return `${rtkPath}\n`;
        if (cmd === 'which jcodemunch') throw new Error('not found');
        return '';
      };
      await initCommand(tempDir, { force: false, exec });

      const hooksDir = join(tempDir, '.claude', 'hooks', 'scripts');
      for (const hookFile of ['pre-tool-use.ts', 'post-tool-use.ts', 'session-start.ts']) {
        const content = readFileSync(join(hooksDir, hookFile), 'utf-8');
        const { diagnostics } = ts.transpileModule(content, {
          reportDiagnostics: true,
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        });
        expect(diagnostics?.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')) ?? []).toEqual([]);
        if (hookFile !== 'post-tool-use.ts') {
          expect(content).toContain('/opt/rtk*\\/bin/rtk');
        }
      }
    });

    it('omits rtk path when rtk is not available', async () => {
      const exec: ExecFn = () => { throw new Error('not found'); };
      await initCommand(tempDir, { force: false, exec });

      const hooksDir = join(tempDir, '.claude', 'hooks', 'scripts');
      for (const hookFile of ['pre-tool-use.ts', 'session-start.ts']) {
        const content = readFileSync(join(hooksDir, hookFile), 'utf-8');
        // Should still have the template structure but with unresolved placeholder
        expect(content).toContain('Detected tools:');
        // Should have unresolved placeholder (renderTemplate leaves unknown vars)
        expect(content).toContain('{{RTK_PATH}}');
        // Should NOT have the resolved rtk path from the "available" test
        expect(content).not.toContain('/usr/local/bin/rtk');
      }
    });

    it('works without exec parameter (real detection)', async () => {
      // Should not throw — environment detection is best-effort
      await initCommand(tempDir, { force: false });
      expect(existsSync(join(tempDir, '.claude', 'hooks', 'scripts', 'pre-tool-use.ts'))).toBe(true);
    });

    it('resolves absolute npx path with PATH prefix for hook commands', async () => {
      const claudeDir = join(tempDir, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({}));
      const exec: ExecFn = (cmd: string) => {
        if (cmd === 'which rtk') throw new Error('not found');
        if (cmd === 'which jcodemunch') throw new Error('not found');
        if (cmd === 'command -v npx') return '/home/user/.nvm/versions/node/v20.0.0/bin/npx\n';
        return '';
      };
      await initCommand(tempDir, { force: false, exec });

      const settings = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf-8'));
      for (const event of ['PreToolUse', 'PostToolUse', 'SessionStart']) {
        const command = settings.hooks[event][0].hooks[0].command;
        expect(command).toContain('PATH="/home/user/.nvm/versions/node/v20.0.0/bin:$PATH"');
        expect(command).toContain('/home/user/.nvm/versions/node/v20.0.0/bin/npx tsx');
        // Uses CLAUDE_PROJECT_DIR instead of FQ path
        expect(command).toContain('${CLAUDE_PROJECT_DIR}/.claude/hooks/scripts/');
        expect(command).not.toContain(tempDir);
      }
    });

    it('falls back to bare npx when command -v fails', async () => {
      const claudeDir = join(tempDir, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({}));
      const exec: ExecFn = () => { throw new Error('not found'); };
      await initCommand(tempDir, { force: false, exec });

      const settings = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf-8'));
      const command = settings.hooks.PreToolUse[0].hooks[0].command;
      expect(command).toContain('npx tsx');
      expect(command).toContain('${CLAUDE_PROJECT_DIR}/.claude/hooks/scripts/pre-tool-use.ts');
      expect(command).not.toContain(tempDir);
    });

    it('updates hook commands on re-init when npx path changes', async () => {
      const claudeDir = join(tempDir, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({}));
      const exec1: ExecFn = (cmd: string) => {
        if (cmd === 'which rtk') throw new Error('not found');
        if (cmd === 'which jcodemunch') throw new Error('not found');
        if (cmd === 'command -v npx') return '/old/npx\n';
        return '';
      };
      await initCommand(tempDir, { force: false, exec: exec1 });

      const exec2: ExecFn = (cmd: string) => {
        if (cmd === 'which rtk') throw new Error('not found');
        if (cmd === 'which jcodemunch') throw new Error('not found');
        if (cmd === 'command -v npx') return '/new/bin/npx\n';
        return '';
      };
      await initCommand(tempDir, { force: false, exec: exec2 });

      const settings = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf-8'));
      // Should have updated to new path, not duplicated
      expect(settings.hooks.PreToolUse.length).toBe(1);
      expect(settings.hooks.PreToolUse[0].hooks[0].command).toContain('/new/bin/npx tsx');
      expect(settings.hooks.PreToolUse[0].hooks[0].command).toContain('PATH="/new/bin:$PATH"');
      expect(settings.hooks.PreToolUse[0].hooks[0].command).not.toContain('/old/');
    });
  });

  describe('gitignore management', () => {
    it('creates .gitignore with rig-managed section when none exists', async () => {
      await initCommand(tempDir, { force: false });
      const gitignore = readFileSync(join(tempDir, '.gitignore'), 'utf-8');
      expect(gitignore).toContain('rig-managed');
      expect(gitignore).toContain('.harness.yaml.local');
      expect(gitignore).toContain('*.session-cache.json');
      expect(gitignore).toContain('graphify-out/');
    });

    it('does not duplicate rig-managed section on re-init', async () => {
      await initCommand(tempDir, { force: false });
      await initCommand(tempDir, { force: false });
      const gitignore = readFileSync(join(tempDir, '.gitignore'), 'utf-8');
      const matches = gitignore.match(/rig-managed/g);
      expect(matches).toHaveLength(2); // opening + closing marker
    });

    it('preserves user entries in .gitignore', async () => {
      await initCommand(tempDir, { force: false });
      const gitignorePath = join(tempDir, '.gitignore');
      const original = readFileSync(gitignorePath, 'utf-8');
      // Prepend a user entry before the rig section
      writeFileSync(gitignorePath, 'node_modules/\n' + original);

      await initCommand(tempDir, { force: false });
      const after = readFileSync(gitignorePath, 'utf-8');
      expect(after).toContain('node_modules/');
      expect(after).toContain('.harness.yaml.local');
    });

    it('adds new entries to existing rig-managed section on re-init', async () => {
      await initCommand(tempDir, { force: false });
      const gitignorePath = join(tempDir, '.gitignore');
      // Remove graphify-out/ to simulate an older rig install
      let content = readFileSync(gitignorePath, 'utf-8');
      content = content.replace('graphify-out/\n', '');
      writeFileSync(gitignorePath, content);

      await initCommand(tempDir, { force: false });
      const after = readFileSync(gitignorePath, 'utf-8');
      // Should have been added back without duplicating the section
      expect(after).toContain('graphify-out/');
      const matches = after.match(/rig-managed/g);
      expect(matches).toHaveLength(2); // still just opening + closing marker
    });
  });

  describe('permissions', () => {
    const noTools: ExecFn = () => { throw new Error('not found'); };

    // ── Default init (no --broad-permissions) ──

    it('default init adds no allow permissions (all allows are opt-in via --broad-permissions)', async () => {
      const claudeDir = join(tempDir, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({}));
      await initCommand(tempDir, { force: false, exec: noTools });

      const settings = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf-8'));
      expect(settings.permissions.allow).toHaveLength(0);
    });

    it('default init always adds secret file deny list regardless of --broad-permissions', async () => {
      const claudeDir = join(tempDir, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({}));
      await initCommand(tempDir, { force: false, exec: noTools });

      const settings = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf-8'));
      const deny = settings.permissions.deny;
      expect(deny).toContain('Read(**/secrets/**)');
      expect(deny).toContain('Read(**/credentials/**)');
      expect(deny).toContain('Read(**/*.pem)');
      expect(deny).toContain('Read(**/*.key)');
      expect(deny).toContain('Edit(**/secrets/**)');
      expect(deny).toContain('Edit(**/credentials/**)');
      expect(deny).toContain('Edit(**/*.pem)');
      expect(deny).toContain('Edit(**/*.key)');
    });

    it('default init does not add Write(**/...) deny entries (Edit rules cover all file-editing tools)', async () => {
      const claudeDir = join(tempDir, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({}));
      await initCommand(tempDir, { force: false, exec: noTools });

      const settings = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf-8'));
      const deny = settings.permissions.deny;
      expect(deny).not.toContain('Write(**/secrets/**)');
      expect(deny).not.toContain('Write(**/credentials/**)');
      expect(deny).not.toContain('Write(**/*.pem)');
      expect(deny).not.toContain('Write(**/*.key)');
    });

    it('re-init migrates away stale Write(**/...) deny entries from prior rig installs', async () => {
      const claudeDir = join(tempDir, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({
        permissions: {
          allow: [],
          deny: [
            'Read(**/secrets/**)',
            'Edit(**/secrets/**)',
            'Write(**/secrets/**)',
            'Write(**/credentials/**)',
            'Write(**/*.pem)',
            'Write(**/*.key)',
            'Bash(rm *)', // unrelated user deny entry — must survive
          ],
        },
      }));
      await initCommand(tempDir, { force: false, exec: noTools });

      const settings = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf-8'));
      const deny = settings.permissions.deny;
      expect(deny).not.toContain('Write(**/secrets/**)');
      expect(deny).not.toContain('Write(**/credentials/**)');
      expect(deny).not.toContain('Write(**/*.pem)');
      expect(deny).not.toContain('Write(**/*.key)');
      // Untouched entries survive the migration
      expect(deny).toContain('Read(**/secrets/**)');
      expect(deny).toContain('Edit(**/secrets/**)');
      expect(deny).toContain('Bash(rm *)');
    });

    it('re-init removes the dead one-slash Read allow entries, with or without --broad-permissions', async () => {
      const claudeDir = join(tempDir, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      const seed = {
        permissions: {
          allow: [
            'Read(/tmp/rig-session-*.json)', // stale: project-relative, never matched
            'Read(/private/tmp/rig-session-*.json)', // stale
            'Read(//tmp/rig-session-*.json)', // correct absolute form, must survive
            'Read(/tmp/other)', // user's own entry, must survive
            'Bash(git status)', // user's own entry, must survive
          ],
          deny: [],
        },
      };
      const survivors = [
        'Read(//tmp/rig-session-*.json)',
        'Read(/tmp/other)',
        'Bash(git status)',
      ];

      for (const broadPermissions of [false, true]) {
        writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify(seed));
        await initCommand(tempDir, { force: false, broadPermissions, exec: noTools });
        const first = readFileSync(join(claudeDir, 'settings.json'), 'utf-8');
        const allow: string[] = JSON.parse(first).permissions.allow;

        expect(allow).not.toContain('Read(/tmp/rig-session-*.json)');
        expect(allow).not.toContain('Read(/private/tmp/rig-session-*.json)');
        for (const entry of survivors) expect(allow).toContain(entry);
        expect(allow.filter((e) => e === 'Read(//tmp/rig-session-*.json)')).toHaveLength(1);

        // Idempotent: a second run changes nothing.
        await initCommand(tempDir, { force: false, broadPermissions, exec: noTools });
        expect(readFileSync(join(claudeDir, 'settings.json'), 'utf-8')).toBe(first);
      }
    }, 20000);

    // ── --broad-permissions flag ──

    it('--broad-permissions adds required MCP and session-cache allow permissions', async () => {
      const claudeDir = join(tempDir, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({}));
      await initCommand(tempDir, { force: false, broadPermissions: true, exec: noTools });

      const settings = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf-8'));
      expect(settings.permissions.allow).toContain('mcp__jcodemunch__*');
      expect(settings.permissions.allow).toContain('mcp__graphify__*');
      expect(settings.permissions.allow).toContain('Bash(cat /tmp/rig-session-*)');
      expect(settings.permissions.allow).toContain('Bash(ls /tmp/rig-session-*)');
      expect(settings.permissions.allow).toContain('Read(//tmp/rig-session-*.json)');
      expect(settings.permissions.allow).toContain('Read(//private/tmp/rig-session-*.json)');
      expect(settings.permissions.allow).toContain('Bash(npx:*)');
    });

    it('--broad-permissions adds rtk when rtk is available', async () => {
      const claudeDir = join(tempDir, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({}));
      const exec: ExecFn = (cmd: string) => {
        if (cmd === 'which rtk') return '/usr/local/bin/rtk\n';
        throw new Error('not found');
      };
      await initCommand(tempDir, { force: false, broadPermissions: true, exec });

      const settings = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf-8'));
      expect(settings.permissions.allow).toContain('Bash(rtk:*)');
    });

    it('--broad-permissions does NOT add rtk when rtk is not available', async () => {
      const claudeDir = join(tempDir, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({}));
      await initCommand(tempDir, { force: false, broadPermissions: true, exec: noTools });

      const settings = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf-8'));
      expect(settings.permissions.allow).not.toContain('Bash(rtk:*)');
    });

    it('--broad-permissions adds broad bash permissions for common read-only shell operations', async () => {
      const claudeDir = join(tempDir, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({}));
      await initCommand(tempDir, { force: false, broadPermissions: true, exec: noTools });

      const settings = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf-8'));
      expect(settings.permissions.allow).toContain('Bash(ls:*)');
      expect(settings.permissions.allow).toContain('Bash(cat:*)');
      expect(settings.permissions.allow).toContain('Bash(grep:*)');
      expect(settings.permissions.allow).toContain('Bash(find:*)');
      expect(settings.permissions.allow).toContain('Bash(which:*)');
      expect(settings.permissions.allow).toContain('Bash(node:*)');
      expect(settings.permissions.allow).toContain('Bash(npm:*)');
    });

    it('--broad-permissions is idempotent on re-init (no duplicates)', async () => {
      const claudeDir = join(tempDir, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({}));
      const exec: ExecFn = (cmd: string) => {
        if (cmd === 'which rtk') return '/usr/local/bin/rtk\n';
        throw new Error('not found');
      };
      await initCommand(tempDir, { force: false, broadPermissions: true, exec });
      await initCommand(tempDir, { force: false, broadPermissions: true, exec });

      const settings = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf-8'));
      const rtkCount = settings.permissions.allow.filter((p: string) => p === 'Bash(rtk:*)').length;
      expect(rtkCount).toBe(1);
      const jmCount = settings.permissions.allow.filter((p: string) => p === 'mcp__jcodemunch__*').length;
      expect(jmCount).toBe(1);
      const lsCount = settings.permissions.allow.filter((p: string) => p === 'Bash(ls:*)').length;
      expect(lsCount).toBe(1);
      const denyCount = settings.permissions.deny.filter((p: string) => p === 'Read(**/secrets/**)').length;
      expect(denyCount).toBe(1);
    });

    it('--broad-permissions preserves existing user permissions on re-init', async () => {
      const claudeDir = join(tempDir, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({
        permissions: { allow: ['Bash(git status:*)'], deny: ['Bash(rm *)'] },
      }));
      await initCommand(tempDir, { force: false, broadPermissions: true, exec: noTools });

      const settings = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf-8'));
      expect(settings.permissions.allow).toContain('Bash(git status:*)');
      expect(settings.permissions.allow).toContain('mcp__jcodemunch__*');
      expect(settings.permissions.deny).toContain('Bash(rm *)');
      expect(settings.permissions.deny).toContain('Read(**/secrets/**)');
    });
  });
});

describe('install record and backups', { timeout: 20000 }, () => {
  let dir: string;
  const skill = () => join(dir, '.claude', 'skills', 'brain-plus', 'SKILL.md');
  const recordPath = () => join(dir, '.claude', '.rig-installed.json');
  const skillKey = '.claude/skills/brain-plus/SKILL.md';

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rig-record-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('fresh init records the sha256 of every written skill, agent and reference', async () => {
    const report = await initCommand(dir, { force: false });
    const record = JSON.parse(readFileSync(recordPath(), 'utf-8')) as { files: Record<string, string> };
    expect(record.files[skillKey]).toBe(createHash('sha256').update(readFileSync(skill(), 'utf-8')).digest('hex'));
    expect(Object.keys(record.files)).toContain('.claude/agents/implementer.md');
    expect(Object.keys(record.files)).toContain('.claude/skills/loop-design/references/agent-loops.md');
    expect(report).toEqual({ backedUp: [], replaced: [] });
  });

  it('re-init with an unchanged file makes no backup', async () => {
    await initCommand(dir, { force: false });
    const report = await initCommand(dir, { force: false });
    expect(report.backedUp).toEqual([]);
    expect(existsSync(skill() + '.rig-backup')).toBe(false);
  });

  it('re-init after editing a rig-marked skill backs up the edit and reports it', async () => {
    await initCommand(dir, { force: false });
    const edited = readFileSync(skill(), 'utf-8') + '\n# my edit\n';
    writeFileSync(skill(), edited);
    const report = await initCommand(dir, { force: false });
    expect(readFileSync(skill() + '.rig-backup', 'utf-8')).toBe(edited);
    expect(readFileSync(skill(), 'utf-8')).not.toContain('my edit');
    expect(report.backedUp).toEqual([skillKey]);
  });

  it('returns an InitReport listing one replaced and one backed-up file', async () => {
    await initCommand(dir, { force: false });
    const agent = join(dir, '.claude', 'agents', 'implementer.md');
    const tpl = readFileSync(agent, 'utf-8');
    // Recorded hash matches the file, but the on-disk content differs from the new
    // template: simulates an older shipped version being replaced without backup.
    const old = tpl + '\n<!-- older shipped version -->\n';
    writeFileSync(agent, old);
    const recPath = recordPath();
    const rec = JSON.parse(readFileSync(recPath, 'utf-8'));
    rec.files['.claude/agents/implementer.md'] = sha256(old);
    writeFileSync(recPath, JSON.stringify(rec));
    writeFileSync(skill(), readFileSync(skill(), 'utf-8') + '\n# edit\n');

    const report = await initCommand(dir, { force: false });
    expect(report.replaced).toEqual(['.claude/agents/implementer.md']);
    expect(report.backedUp).toEqual([skillKey]);
    expect(existsSync(agent + '.rig-backup')).toBe(false);
  });

  it('a rig-marked file with no record (pre-record install) is backed up and reported', async () => {
    await initCommand(dir, { force: false });
    rmSync(recordPath());
    const original = readFileSync(skill(), 'utf-8');
    writeFileSync(skill(), original + '\n# old install\n');
    const report = await initCommand(dir, { force: false });
    expect(report.backedUp).toContain(skillKey);
    expect(readFileSync(skill() + '.rig-backup', 'utf-8')).toContain('old install');
  });

  it('leaves a file without the marker untouched', async () => {
    await initCommand(dir, { force: false });
    writeFileSync(skill(), '# entirely mine\n');
    const report = await initCommand(dir, { force: false });
    expect(readFileSync(skill(), 'utf-8')).toBe('# entirely mine\n');
    expect(report.backedUp).toEqual([]);
    expect(existsSync(skill() + '.rig-backup')).toBe(false);
  });

  it('--force overwrites but still backs up an edited file', async () => {
    await initCommand(dir, { force: false });
    writeFileSync(skill(), '# entirely mine\n');
    const report = await initCommand(dir, { force: true });
    expect(readFileSync(skill() + '.rig-backup', 'utf-8')).toBe('# entirely mine\n');
    expect(readFileSync(skill(), 'utf-8')).toContain('brain+');
    expect(report.backedUp).toEqual([skillKey]);
  });

  it('a second edit after re-init never overwrites the first backup', async () => {
    await initCommand(dir, { force: false });
    const first = readFileSync(skill(), 'utf-8') + '\n# first edit\n';
    writeFileSync(skill(), first);
    await initCommand(dir, { force: false });
    const second = readFileSync(skill(), 'utf-8') + '\n# second edit\n';
    writeFileSync(skill(), second);
    const report = await initCommand(dir, { force: false });
    expect(readFileSync(skill() + '.rig-backup', 'utf-8')).toBe(first);
    expect(readFileSync(skill() + '.rig-backup.1', 'utf-8')).toBe(second);
    expect(report.backedUp).toEqual([skillKey]);
  }, 20000); // three full inits

  it('removeShippedFile never overwrites an existing backup', async () => {
    await initCommand(dir, { force: false });
    const rel = '.claude/agents/spec-reviewer.md';
    const abs = join(dir, rel);
    const record = readInstallRecord(dir);
    writeFileSync(abs + '.rig-backup', 'earlier backup\n');
    const edited = readFileSync(abs, 'utf-8') + '\nedit\n';
    writeFileSync(abs, edited);
    expect(removeShippedFile(rel, record)).toBe('backed-up');
    expect(readFileSync(abs + '.rig-backup', 'utf-8')).toBe('earlier backup\n');
    expect(readFileSync(abs + '.rig-backup.1', 'utf-8')).toBe(edited);
  });

  it('removeShippedFile deletes unedited, backs up edited, keeps unmarked', async () => {
    await initCommand(dir, { force: false });
    const record = readInstallRecord(dir);
    const agentRel = '.claude/agents/scout.md';
    const specRel = '.claude/agents/spec-reviewer.md';
    const codeRel = '.claude/agents/code-reviewer.md';
    writeFileSync(join(dir, specRel), readFileSync(join(dir, specRel), 'utf-8') + '\nedit\n');
    writeFileSync(join(dir, codeRel), '# mine\n');

    expect(removeShippedFile(agentRel, record)).toBe('removed');
    expect(existsSync(join(dir, agentRel))).toBe(false);
    expect(removeShippedFile(specRel, record)).toBe('backed-up');
    expect(existsSync(join(dir, specRel + '.rig-backup'))).toBe(true);
    expect(removeShippedFile(codeRel, record)).toBe('kept');
    expect(readFileSync(join(dir, codeRel), 'utf-8')).toBe('# mine\n');
    expect(removeShippedFile(agentRel, record)).toBe('missing');
  });
});
