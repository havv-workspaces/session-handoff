// Optional GitNexus re-index. Only when the user demonstrably uses GitNexus; otherwise silent no-op.
import fs from 'node:fs';
import path from 'node:path';
import { childProcess } from './lazy.ts';

export interface Detect {
  found: boolean;
  via?: 'dir' | 'path';
  exe?: string;
}

/** Finds an executable on PATH (honours PATHEXT on Windows). */
export function whichExe(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const sep = platform === 'win32' ? ';' : ':';
  const exts = platform === 'win32' ? ['', ...(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)] : [''];
  for (const dir of (env.PATH ?? env.Path ?? '').split(sep).filter(Boolean)) {
    for (const ext of exts) {
      const f = path.join(dir, name + ext);
      try {
        if (fs.statSync(f).isFile()) return f;
      } catch {
        /* next */
      }
    }
  }
  return null;
}

export function detectGitnexus(repoRoot: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Detect {
  try {
    if (fs.statSync(path.join(repoRoot, '.gitnexus')).isDirectory()) return { found: true, via: 'dir' };
  } catch {
    /* not indexed here */
  }
  const exe = whichExe('gitnexus', env, platform);
  return exe ? { found: true, via: 'path', exe } : { found: false };
}

/** True when the root CLAUDE.md says (in common phrasing) that indexing must not happen at root. */
export function rootForbidsIndex(rootRepo: string): boolean {
  try {
    const text = fs.readFileSync(path.join(rootRepo, 'CLAUDE.md'), 'utf8');
    return text.split(/\r?\n/).some((l) => /index/i.test(l) && /\broot\b/i.test(l) && /(không|cấm|never|do not|don't|forbidden|must not)/i.test(l));
  } catch {
    return false;
  }
}

export type SpawnSyncFn = typeof import('node:child_process').spawnSync;

export interface GitnexusResult {
  ran: boolean;
  reason?: string;
  target?: string;
  ok?: boolean;
}

export function runGitnexusIndex(
  o: { mode: 'off' | 'auto'; scopeRoot: string; rootRepo: string; timeoutMs?: number; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform },
  spawnFn: SpawnSyncFn = ((...a: unknown[]) => (childProcess().spawnSync as (...x: unknown[]) => unknown)(...a)) as SpawnSyncFn,
): GitnexusResult {
  if (o.mode !== 'auto') return { ran: false, reason: 'gitnexusIndex is off' };
  const env = o.env ?? process.env;
  const platform = o.platform ?? process.platform;
  const det = detectGitnexus(o.scopeRoot, env, platform);
  if (!det.found) return { ran: false, reason: 'gitnexus not detected' };
  if (o.scopeRoot === o.rootRepo && rootForbidsIndex(o.rootRepo)) {
    return { ran: false, reason: 'root CLAUDE.md forbids indexing at root; work from inside a submodule to index it', target: o.scopeRoot };
  }
  const exe = det.exe ?? whichExe('gitnexus', env, platform) ?? 'gitnexus';
  let cmd = exe;
  let args = ['analyze', '--index-only'];
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(exe)) {
    // .cmd shims cannot be spawned directly; arguments here are fixed literals, nothing user-controlled
    cmd = env.ComSpec || 'cmd.exe';
    args = ['/d', '/s', '/c', exe, 'analyze', '--index-only'];
  }
  const r = spawnFn(cmd, args, { cwd: o.scopeRoot, shell: false, timeout: o.timeoutMs ?? 300000, stdio: 'ignore', windowsHide: true });
  const ok = r.status === 0 && !r.error;
  return { ran: true, ok, target: o.scopeRoot, reason: ok ? undefined : r.error ? r.error.message : `exit ${r.status}` };
}

/**
 * Best-effort `gitnexus detect-changes --scope compare --base-ref <sha>` (a HINT: the index may be out of date).
 * Returns trimmed stdout, or null when GitNexus is off/undetected/forbidden or anything fails or times out.
 */
export function gitnexusDetectChanges(
  o: { mode: 'off' | 'auto'; scopeRoot: string; rootRepo: string; baseRef: string; timeoutMs?: number; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform },
  spawnFn: SpawnSyncFn = ((...a: unknown[]) => (childProcess().spawnSync as (...x: unknown[]) => unknown)(...a)) as SpawnSyncFn,
): string | null {
  if (o.mode !== 'auto' || !/^[0-9a-f]{7,40}$/.test(o.baseRef)) return null;
  const env = o.env ?? process.env;
  const platform = o.platform ?? process.platform;
  const det = detectGitnexus(o.scopeRoot, env, platform);
  if (!det.found) return null;
  if (o.scopeRoot === o.rootRepo && rootForbidsIndex(o.rootRepo)) return null;
  const exe = det.exe ?? whichExe('gitnexus', env, platform) ?? 'gitnexus';
  let cmd = exe;
  let args = ['detect-changes', '--scope', 'compare', '--base-ref', o.baseRef];
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(exe)) {
    // shim: every other argument is a fixed literal and baseRef is validated hex
    cmd = env.ComSpec || 'cmd.exe';
    args = ['/d', '/s', '/c', exe, ...args];
  }
  try {
    const r = spawnFn(cmd, args, { cwd: o.scopeRoot, shell: false, timeout: o.timeoutMs ?? 60000, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0 || r.error || typeof r.stdout !== 'string') return null;
    return r.stdout.trim().slice(0, 2000) || null;
  } catch {
    return null;
  }
}
