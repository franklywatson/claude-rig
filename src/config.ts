import { readFile } from 'node:fs/promises';
import { parse as parseYaml } from 'yaml';
import type {
  HarnessConfig,
  EnforcementLevel,
  StaleTestRules,
  TestScopeRules,
  ZeroDefectRules,
  WorkflowRules,
} from './types.js';

export const DEFAULT_CONFIG: HarnessConfig = {
  rules: {
    tool_routing: {
      grep: 'advise',
      find: 'advise',
      glob: 'advise',
      sed_i: 'block',
      cat: 'advise',
      broad_scan: 'block',
      native_read: 'advise',
      native_grep: 'advise',
      native_glob: 'advise',
      rtk_cat_code: 'block',
      scout_explore: 'advise',
      read_line_threshold: 100,
      jcodemunch_divert: 'advise',
      jcodemunch_divert_outline_bytes: 8192,
    },
    constitutional: {
      no_mocks: 'advise',
      evidence_only: 'block',
      full_accounting: 'advise',
    },
    test_integrity: {
      conditional_assert: 'block',
      skip_without_reason: 'advise',
      empty_test: 'block',
    },
    stale_tests: {
      enforcement: 'advise',
      grace_period: 0,
    },
    test_scope: {
      enforcement: 'advise',
      allowed_unscoped: ['vitest watch', 'jest --watch'],
    },
    zero_defect: {
      tolerance: 'strict',
      unrelated_errors: 'advise',
    },
    workflow: {
      branch_discipline: 'advise',
      protected_branches: ['master', 'main'],
      isolation_strategy: 'auto',
      team_execution: 'offer',
      typed_agent_enforcement: 'advise',
      skill_pointers: 'advise',
    },
    enforcement: {
      default_level: 'advise',
    },
  },
};

/**
 * Read and parse one config layer. Returns null when the file is absent,
 * unreadable, unparseable, or not a document with a rules object — an
 * inert layer, skipped by loadConfig. A layer of the wrong shape must
 * never throw out of loadConfig: the hook templates' catch-all would turn
 * that into a silent no-op of the whole harness.
 */
async function readConfigLayer(path: string): Promise<HarnessConfig | null> {
  try {
    const raw = await readFile(path, 'utf-8');
    const parsed = parseYaml(raw) as HarnessConfig | null;
    const isRulesDocument =
      !!parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      !!parsed.rules &&
      typeof parsed.rules === 'object';
    if (!isRulesDocument) {
      debugLog(`config layer skipped (not a rules document): ${path}`);
      return null;
    }
    return parsed;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    debugLog(`config layer skipped (${code ?? 'parse error'}): ${path}`);
    return null;
  }
}

function debugLog(message: string): void {
  if (process.env.RIG_DEBUG) console.error(`[rig] ${message}`);
}

export async function loadConfig(configPath: string): Promise<HarnessConfig> {
  let config = structuredClone(DEFAULT_CONFIG);

  // Layer 1: the project's .harness.yaml over built-in defaults.
  const project = await readConfigLayer(configPath);
  if (project) config = mergeConfigs(config, project);

  // Layer 2: .harness.yaml.local over that — gitignored machine-local
  // overrides (see `rig init`'s gitignore entry). An absent or invalid
  // local file leaves the merged config untouched.
  const local = await readConfigLayer(`${configPath}.local`);
  if (local) config = mergeConfigs(config, local);

  return config;
}

export function mergeConfigs(base: HarnessConfig, override: HarnessConfig): HarnessConfig {
  return {
    rules: {
      tool_routing: { ...base.rules.tool_routing, ...override.rules.tool_routing },
      constitutional: { ...base.rules.constitutional, ...override.rules.constitutional },
      test_integrity: { ...base.rules.test_integrity, ...override.rules.test_integrity },
      stale_tests: { ...(base.rules.stale_tests ?? {}), ...override.rules.stale_tests } as StaleTestRules,
      test_scope: { ...(base.rules.test_scope ?? {}), ...override.rules.test_scope } as TestScopeRules,
      zero_defect: { ...(base.rules.zero_defect ?? {}), ...override.rules.zero_defect } as ZeroDefectRules,
      workflow: { ...(base.rules.workflow ?? {}), ...override.rules.workflow } as WorkflowRules,
      enforcement: { ...(base.rules.enforcement ?? {}), ...override.rules.enforcement } as { default_level: EnforcementLevel },
    },
  };
}

export function getEnforcementLevel(
  config: HarnessConfig,
  category: string,
  rule: string,
): EnforcementLevel {
  const rules = config.rules as Record<string, Record<string, unknown>>;
  const categoryRules = rules[category];
  if (categoryRules && typeof categoryRules[rule] === 'string') {
    return categoryRules[rule] as EnforcementLevel;
  }
  return config.rules.enforcement?.default_level ?? 'advise';
}
