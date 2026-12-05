// Resolves where handoff files go. Pure filesystem inspection, no git commands, OS independent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeHome, dirKind } from './config.ts';
import { sensitiveDirReason } from './pathutil.ts';
import type { Config } from './config.ts';

export interface Resolved {
  scopeRoot: string; // repo (or submodule) containing cwd
  rootRepo: string; // outermost repo that lists scopeRoot as a submodule (== scopeRoot when none)
  isSubmodule: boolean;
  submodulePath?: string; // relative to rootRepo, posix separators
  baseRoot: string; // repo that owns `dir` (informational when global)
  global: boolean; // handoffDir is ~ or absolute: files live outside the repo
  projectSlug: string; // folder name of this repo/submodule inside a global handoffDir
  dir: string; // where handoff files and INDEX.md live
  sharedFile: string; // _shared.md (always tied to the root repo)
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

/** Filesystem-safe folder name: unsafe characters become '-'. */
export function safeSlug(s: string): string {
  const out = s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '').replace(/-+$/, '');
  return out || 'project';
}

export function resolveHandoff(cwd: string, config: Pick<Config, 'handoffDir' | 'perSubmodule'>, home: string = os.homedir(), claudeDir: string = claudeHome()): Resolved {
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
  const kind = dirKind(config.handoffDir);
  const rootSlug = safeSlug(path.basename(rootRepo));
  const projectSlug = submodulePath ? safeSlug(submodulePath) : rootSlug;
  let dir: string;
  let sharedFile: string;
  let baseRoot: string;
  if (kind === 'rel') {
    baseRoot = config.perSubmodule ? scopeRoot : rootRepo;
    const sub = config.handoffDir.split('/');
    dir = path.join(baseRoot, ...sub);
    sharedFile = path.join(rootRepo, ...sub, '_shared.md');
  } else {
    // global directory: one folder per project so projects never mix; perSubmodule is irrelevant here
    const g = kind === 'home' ? path.join(home, ...config.handoffDir.slice(1).split('/').filter(Boolean)) : path.resolve(config.handoffDir);
    baseRoot = scopeRoot;
    dir = path.join(g, projectSlug);
    sharedFile = path.join(g, rootSlug, '_shared.md');
    // last line of defence (also covers --dir and a project slug that lands on a sensitive folder name)
    for (const p of [dir, path.dirname(sharedFile)]) {
      const why = sensitiveDirReason(p, home, [claudeDir]);
      if (why) throw new Error(`handoff directory ${p} is a sensitive location (${why}); choose another handoffDir`);
    }
  }
  return {
    scopeRoot,
    rootRepo,
    isSubmodule: rootRepo !== scopeRoot,
    submodulePath,
    baseRoot,
    global: kind !== 'rel',
    projectSlug,
    dir,
    sharedFile,
    indexFile: path.join(dir, 'INDEX.md'),
  };
}

/** Suggested .gitignore line when a repo-relative handoffDir is inside .claude/ and no .gitignore line seems to cover it. */
export function gitignoreSuggestion(r: Pick<Resolved, 'baseRoot' | 'global'>, config: Pick<Config, 'handoffDir'>): string | null {
  const rel = config.handoffDir;
  if (r.global || !rel.startsWith('.claude/')) return null;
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
