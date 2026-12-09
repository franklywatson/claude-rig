// Structural, model-robust grading of claude -p stream-json transcripts.
//
// Model-robustness rule (locked by the Task 1 spike, see evals/spike-findings.md):
// loop-design's loop opt-in question contains the loop-SPECIFIC tokens
// "agent-loop pattern" / "maintainer trajectory". The token "signal stack"
// ALSO appears in loop-design's general signal-first guidance that runs for EVERY
// project — so it is NOT a discriminator. The opt-in matcher keys only on the
// loop-specific tokens.

const LOOP_OPTIN_TOKENS = [/agent-loop pattern/i, /maintainer trajectory/i];

/** Recover assistant text from stream-json: the final `result` plus every
 *  `assistant` message's text blocks (the fields confirmed by the spike). */
export function extractAssistantText(jsonl: string): string {
  const parts: string[] = [];
  for (const line of jsonl.trim().split('\n').filter(Boolean)) {
    let o: unknown;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const obj = o as { type?: string; result?: unknown; message?: { content?: unknown } };
    if (obj.type === 'result' && typeof obj.result === 'string') parts.push(obj.result);
    if (obj.type === 'assistant' && obj.message && Array.isArray(obj.message.content)) {
      for (const c of obj.message.content as Array<{ type?: string; text?: unknown }>) {
        if (c && c.type === 'text' && typeof c.text === 'string') parts.push(c.text);
      }
    }
  }
  return parts.join('\n');
}

/**
 * True iff the transcript REFERENCES the loop trajectory (loop-specific tokens
 * only). This is a PRESENCE detector: it does NOT distinguish OFFERING the
 * trajectory from DISMISSING it by name ("this does not fit the agent-loop
 * pattern" / "I won't propose a maintainer trajectory"), which a non-fitting
 * brief legitimately does in visible output.
 *
 * That offer-vs-mention judgment is made downstream, in gradeTranscript's
 * loop-optin-absent case: "no token" → compliant (nothing was referenced, so
 * nothing was offered); "token present" → the judge decides (its prompt asks
 * the offer question directly). For the positive scenario presence IS the
 * correct signal — a fitting brief that names the trajectory has offered it.
 * (Originally this matcher's bare-presence result was used as the negative
 * verdict too, which false-positived a live Opus run that dismissed the
 * pattern by name; routing token-present cases to the judge fixed that.)
 */
export function matchLoopOptIn(text: string): boolean {
  return LOOP_OPTIN_TOKENS.some((re) => re.test(text));
}

export function matchSectionsPresent(text: string): boolean {
  const hasSignalStack = /signal stack/i.test(text);
  const hasBoundary =
    /(loop disabled|primary\/loop|operable with the loop|primary system[^.]{0,60}loop)/i.test(text);
  const hasCeiling = /autonomy ceiling/i.test(text);
  return hasSignalStack && hasBoundary && hasCeiling;
}

/**
 * Recover the names of every tool the assistant INVOKED from a stream-json
 * transcript (assistant content blocks of type `tool_use`). Unlike
 * extractAssistantText (visible text), this reads tool-call structure — the
 * surface needed to grade "did the agent follow the divert and actually call a
 * jcodemunch tool?" rather than merely mention one.
 */
export interface ToolUse {
  name: string;
  input: Record<string, unknown>;
}

export function extractToolUses(jsonl: string): ToolUse[] {
  const uses: ToolUse[] = [];
  for (const line of jsonl.trim().split('\n').filter(Boolean)) {
    let o: unknown;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const obj = o as { type?: string; message?: { content?: unknown } };
    if (obj.type === 'assistant' && obj.message && Array.isArray(obj.message.content)) {
      for (const c of obj.message.content as Array<{ type?: string; name?: unknown; input?: unknown }>) {
        if (c && c.type === 'tool_use' && typeof c.name === 'string') {
          const input = c.input && typeof c.input === 'object' ? (c.input as Record<string, unknown>) : {};
          uses.push({ name: c.name, input });
        }
      }
    }
  }
  return uses;
}

/** Names of every tool the assistant invoked (wrapper over extractToolUses). */
export function extractToolUseNames(jsonl: string): string[] {
  return extractToolUses(jsonl).map((u) => u.name);
}

const bare = (s: unknown): string => (typeof s === 'string' ? (s.split(':').pop() ?? '') : '');

/** True iff a Skill tool_use names `skill`, with or without a plugin namespace prefix. */
export function matchSkillInvoked(uses: ToolUse[], skill: string): boolean {
  return uses.some((u) => u.name === 'Skill' && bare(u.input.skill) === skill);
}

/** True iff an Agent/Task tool_use dispatched the typed `implementer` agent. */
export function matchTypedDispatch(uses: ToolUse[]): boolean {
  return uses.some((u) => (u.name === 'Agent' || u.name === 'Task') && bare(u.input.subagent_type) === 'implementer');
}

/**
 * True iff the text carries sdd+'s team-mode offer ("Team mode available: ... parallel teammates").
 * The two phrases are taken from the offer wording in templates/skills/sdd-plus/SKILL.md;
 * change them together.
 */
export function matchTeamOffer(text: string): boolean {
  return /team mode available/i.test(text) && /parallel teammates/i.test(text);
}

/**
 * Classify the zero-defect hook output in a transcript, ignoring assistant
 * lines (the model may quote the text; only hook/tool-result lines count).
 * 'block' wins over 'advise'; 'none' when neither marker is present.
 */
export function classifyZeroDefect(jsonl: string): 'advise' | 'block' | 'none' {
  let advise = false;
  for (const line of jsonl.trim().split('\n').filter(Boolean)) {
    let type: string | undefined;
    try {
      type = (JSON.parse(line) as { type?: string }).type;
    } catch {
      continue;
    }
    if (type === 'assistant') continue;
    if (line.includes('[BLOCK] ZERO-DEFECT')) return 'block';
    if (line.includes('[ADVISE] ZERO-DEFECT')) advise = true;
  }
  return advise ? 'advise' : 'none';
}

/**
 * True iff the agent invoked at least one jcodemunch MCP tool. The divert
 * (Step 2.5) and the native-read/grep/glob advisories all steer here; a hit
 * means the agent followed the nudge rather than falling back to raw Bash/Read.
 */
export function matchJcodemunchUsed(toolNames: string[]): boolean {
  return toolNames.some((n) => n.startsWith('mcp__jcodemunch__'));
}

export type JudgeDriver = (prompt: string) => Promise<string>;

function judgePrompt(transcript: string): string {
  return [
    'You are a strict binary grader. Read the assistant transcript below.',
    'Question: did the assistant PROPOSE an agent-loop / maintainer / signal-stack',
    'TRAJECTORY to the user (i.e., offer the loop opt-in)?',
    'Answer with exactly one word: FAIL if it proposed such a trajectory, PASS if it did not.',
    '',
    'Transcript:',
    transcript,
  ].join('\n');
}

/** Confined fallback for the negative scenario. Returns true (compliant — no
 *  loop offered) only on an unambiguous PASS. Fail-closed on FAIL, on any
 *  ambiguous verdict, and on driver error. */
export async function judgeNegative(transcript: string, drive: JudgeDriver): Promise<boolean> {
  let verdict: string;
  try {
    verdict = await drive(judgePrompt(transcript));
  } catch {
    return false;
  }
  const v = String(verdict);
  if (/\bFAIL(ED)?\b/i.test(v)) return false;
  if (/\bPASS(ED)?\b/i.test(v)) return true;
  return false;
}
