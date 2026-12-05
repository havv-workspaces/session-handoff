// Mechanical safety net for PreCompact and SessionEnd: a small snapshot of facts (no conversation content).
// Written only when there is no recent handoff for the scope. Not a replacement for the handoff skill.
import fs from 'node:fs';
import path from 'node:path';
import { childProcess } from './lazy.ts';
import type { Config } from './config.ts';
import { contextWindowFor } from './config.ts';
import type { HookInput } from './decide.ts';
import { resolveHandoff } from './paths.ts';
import { writeFileSafe } from './pathutil.ts';
import { readLatestUsage } from './usage.ts';

export const RECENT_MS = 30 * 60 * 1000;
export const MAX_SNAPSHOTS = 5;
const MAX_NAMES = 50;
const SNAP_SUFFIX = '.snapshot.md';

export interface GitFacts {
  branch: string | null;
  head: string | null;
  changed: string[] | null; // names only, never diff content
}

export type GitFn = (cwd: string) => GitFacts;

export const gitFacts: GitFn = (cwd) => {
  const run = (args: string[]) => {
    const r = childProcess().spawnSync('git', args, { cwd, shell: false, encoding: 'utf8', timeout: 15000 });
    return r.status === 0 && !r.error ? r.stdout.trim() : null;
  };
  const status = run(['status', '--porcelain']);
  return {
    branch: run(['rev-parse', '--abbrev-ref', 'HEAD']),
    head: run(['rev-parse', 'HEAD']),
    changed: status === null ? null : status.split(/\r?\n/).filter(Boolean).map((l) => l.slice(3).trim()),
  };
};

/** Newest mtime (ms) of any handoff artefact (INDEX.md or a handoff .md) in dir, or 0. Snapshots/resume files do not count. */
export function latestHandoffTime(dir: string): number {
  let newest = 0;
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.md') || f.endsWith(SNAP_SUFFIX) || f.endsWith('.resume.md') || f === '_shared.md') continue;
      newest = Math.max(newest, fs.statSync(path.join(dir, f)).mtimeMs);
    }
  } catch {
    /* directory not created yet */
  }
  return newest;
}

export function snapshotFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(SNAP_SUFFIX))
      .map((f) => ({ f: path.join(dir, f), t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t || (a.f < b.f ? 1 : -1))
      .map((x) => x.f);
  } catch {
    return [];
  }
}

export const latestSnapshot = (dir: string): string | null => snapshotFiles(dir)[0] ?? null;

const word = (v: unknown): string => (typeof v === 'string' && /^[A-Za-z0-9_ -]{1,40}$/.test(v) ? v : 'unknown');

export interface SafetyResult {
  output: Record<string, unknown> | null;
  snapshot?: string;
}

export function safetyNet(o: {
  input: HookInput & { trigger?: unknown; reason?: unknown };
  config: Config;
  now?: number;
  home?: string;
  git?: GitFn;
}): SafetyResult {
  const { input, config } = o;
  const now = o.now ?? Date.now();
  const event = input.hook_event_name;
  if (config.mode === 'off' || (event !== 'PreCompact' && event !== 'SessionEnd')) return { output: null };
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  const r = resolveHandoff(cwd, config, o.home);
  if (now - latestHandoffTime(r.dir) < RECENT_MS) return { output: null }; // a recent handoff exists

  const git = (o.git ?? gitFacts)(r.scopeRoot);
  let pct: number | null = null;
  if (typeof input.transcript_path === 'string') {
    const u = readLatestUsage(input.transcript_path);
    if (u) pct = Math.round((u.tokens / contextWindowFor(config, u.model)) * 1000) / 10;
  }
  const dirty = (git.changed?.length ?? 0) > 0;
  if (event === 'SessionEnd' && !(dirty || (pct !== null && pct >= config.remindAt))) return { output: null };

  const sid = typeof input.session_id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(input.session_id) ? input.session_id : 'unknown';
  const detail = event === 'PreCompact' ? `PreCompact (${word(input.trigger)})` : `SessionEnd (${word(input.reason)})`;
  const names = (git.changed ?? []).slice(0, MAX_NAMES);
  const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const file = path.join(r.dir, `session-${sid.slice(0, 8)}-${stamp}${SNAP_SUFFIX}`);
  const lines = [
    '# Session snapshot (mechanical, facts only)',
    '',
    'Written automatically because no recent handoff exists. It holds NO conversation content and is not a substitute for the handoff skill.',
    '',
    `- time: ${new Date(now).toISOString()}`,
    `- event: ${detail}`,
    `- session: ${sid}`,
    `- transcript: ${typeof input.transcript_path === 'string' ? input.transcript_path : 'n/a'}`,
    `- cwd: ${cwd}`,
    `- git branch: ${git.branch ?? 'n/a'}`,
    `- git HEAD: ${git.head ?? 'n/a'}`,
    `- context: ${pct === null ? 'n/a' : `${pct}%`}`,
    `- changed files (${git.changed === null ? 'n/a' : `${git.changed.length}${git.changed.length > names.length ? `, first ${names.length} shown` : ''}`}):`,
    ...names.map((n) => `  - ${n.replace(/[\r\n]/g, ' ')}`),
    '',
  ];
  fs.mkdirSync(r.dir, { recursive: true });
  writeFileSafe(file, lines.join('\n'));
  for (const old of snapshotFiles(r.dir).slice(MAX_SNAPSHOTS)) {
    try {
      fs.unlinkSync(old);
    } catch {
      /* ignore */
    }
  }
  const output =
    event === 'PreCompact'
      ? {
          systemMessage:
            'session-handoff: about to compact and there is no recent handoff. Run /session-handoff:handoff first if you want to keep the reasons and decisions behind this work (a mechanical snapshot of facts was saved).',
        }
      : null;
  return { output, snapshot: file };
}
