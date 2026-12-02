// Resolves where handoff files go. Pure filesystem inspection, no git commands, OS independent.
import fs from 'node:fs';
import path from 'node:path';
import type { Config } from './config.ts';

export interface Resolved {
  scopeRoot: string; // repo (or submodule) containing cwd
  rootRepo: string; // outermost repo that lists scopeRoot as a submodule (== scopeRoot when none)
  isSubmodule: boolean;
  submodulePath?: string; // relative to rootRepo, posix separators
  baseRoot: string; // repo that owns `dir`
  dir: string; // where handoff files and INDEX.md live
  sharedFile: string; // _shared.md (always in the root repo handoff dir)
  indexFile: string;
}

export function findGitRoot(start: string): string | null {
  let d = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

export function submodulePaths(repo: string): string[] {
  try {
    const text = fs.readFileSync(path.join(repo, '.gitmodules'), 'utf8');
    return [...text.matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)].map((m) => m[1].replace(/\\/g, '/').replace(/\/+$/, ''));
  } catch {
    return [];
  }
}

export function resolveHandoff(cwd: string, config: Pick<Config, 'handoffDir' | 'perSubmodule'>): Resolved {
  const scopeRoot = findGitRoot(cwd) ?? path.resolve(cwd);
  let rootRepo = scopeRoot;
  let submodulePath: string | undefined;
  for (;;) {
    const parent = findGitRoot(path.dirname(rootRepo));
    if (!parent) break;
    const rel = path.relative(parent, rootRepo).split(path.sep).join('/');
    if (!submodulePaths(parent).includes(rel)) break;
    submodulePath = submodulePath ? `${rel}/${submodulePath}` : rel;
    rootRepo = parent;
  }
  const baseRoot = config.perSubmodule ? scopeRoot : rootRepo;
  const sub = config.handoffDir.split('/');
  const dir = path.join(baseRoot, ...sub);
  return {
    scopeRoot,
    rootRepo,
    isSubmodule: rootRepo !== scopeRoot,
    submodulePath,
    baseRoot,
    dir,
    sharedFile: path.join(rootRepo, ...sub, '_shared.md'),
    indexFile: path.join(dir, 'INDEX.md'),
  };
}

/** Suggested .gitignore line when handoffDir is inside .claude/ and no .gitignore line at baseRoot seems to cover it. */
export function gitignoreSuggestion(r: Pick<Resolved, 'baseRoot'>, config: Pick<Config, 'handoffDir'>): string | null {
  const rel = config.handoffDir;
  if (!rel.startsWith('.claude/')) return null;
  let lines: string[] = [];
  try {
    lines = fs.readFileSync(path.join(r.baseRoot, '.gitignore'), 'utf8').split(/\r?\n/);
  } catch {
    /* no .gitignore yet */
  }
  const norm = (s: string) => s.trim().replace(/^\//, '').replace(/\/\*{0,2}$/, '');
  const covered = lines.map(norm).some((l) => l !== '' && (l === rel || rel.startsWith(`${l}/`)));
  return covered ? null : `${rel}/`;
}
