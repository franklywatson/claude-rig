import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Injectable existence probe (defaults to fs.existsSync) so tests need no real tree. */
export type ExistsFn = (path: string) => boolean;

const WORKTREE_SEGMENTS = ['.worktrees', '.claude/worktrees'];

/**
 * True when an edited file belongs to the project at `projectRoot`: it lies
 * inside the root and not inside a nested git worktree or repository. Nested
 * work trees are recognised by a conventional worktree directory segment, or
 * more robustly by any ancestor directory between the file and the root that
 * contains a `.git` entry (a FILE for linked worktrees).
 */
export function isInProject(
  filePath: string,
  projectRoot: string,
  exists: ExistsFn = existsSync,
): boolean {
  const root = resolve(projectRoot);
  const abs = isAbsolute(filePath) ? resolve(filePath) : resolve(root, filePath);
  const rel = relative(root, abs);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;

  const posixRel = rel.split(sep).join('/');
  const padded = `/${posixRel}`;
  if (WORKTREE_SEGMENTS.some(seg => padded.includes(`/${seg}/`))) return false;

  for (let dir = dirname(abs); dir !== root && dir.length > root.length; dir = dirname(dir)) {
    if (exists(join(dir, '.git'))) return false;
  }
  return true;
}
