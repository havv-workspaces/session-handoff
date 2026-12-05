// Config loading: defaults < ~/.claude/session-handoff.json < <project>/.claude/session-handoff.json.
// The project file is untrusted (a cloned repo controls it): behaviour keys are honoured from the user file only.
// Never throws: invalid values fall back to defaults and are reported as warnings.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInsideDir, sensitiveDirReason } from './pathutil.ts';

export type Mode = 'off' | 'remind' | 'auto';
export type ContextWindow = number | Record<string, number>;

export interface Config {
  mode: Mode;
  remindAt: number;
  autoAt: number;
  contextWindow: ContextWindow;
  maxChain: number;
  archiveAfterDays: number;
  maxHandoffTokens: number;
  continue: boolean;
  continueMode: 'headless' | 'terminal';
  handoffDir: string;
  perSubmodule: boolean;
  gitnexusIndex: 'off' | 'auto';
  language: 'auto' | 'vi' | 'en';
}

export const CONFIG_FILE = 'session-handoff.json';

export const DEFAULTS: Config = {
  mode: 'remind',
  remindAt: 70,
  autoAt: 85,
  contextWindow: 1000000,
  maxChain: 3,
  archiveAfterDays: 30,
  maxHandoffTokens: 3000,
  continue: false,
  continueMode: 'headless',
  handoffDir: '~/.claude/session-handoff',
  perSubmodule: false,
  gitnexusIndex: 'off',
  language: 'auto',
};

export function claudeHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

export type DirKind = 'home' | 'abs' | 'rel';

export function dirKind(dir: string): DirKind {
  if (dir === '~' || dir.startsWith('~/')) return 'home';
  if (path.isAbsolute(dir) || /^[a-zA-Z]:(\/|$)/.test(dir) || dir.startsWith('/')) return 'abs';
  return 'rel';
}

// Top-level system locations that must never receive handoff files (compared lowercase, drive stripped).
const SYSTEM_TOP = new Set(['etc', 'bin', 'sbin', 'usr', 'lib', 'lib64', 'boot', 'dev', 'proc', 'sys', 'system', 'library', 'windows', 'program files', 'program files (x86)', 'programdata']);

export function isSystemDir(dir: string): boolean {
  const segs = dir.replace(/^[a-zA-Z]:/, '').split('/').filter(Boolean);
  return segs.length < 2 || SYSTEM_TOP.has(segs[0].toLowerCase());
}

/** Returns the normalized handoffDir (forward slashes, no trailing slash) or an error. */
export function normalizeHandoffDir(v: unknown): string | { error: string } {
  if (typeof v !== 'string' || !v.trim()) return { error: 'must be a non-empty string' };
  if (v.split(/[\\/]/).includes('..')) return { error: 'must not contain ".." segments' };
  let d = v.trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (d.length > 1) d = d.replace(/\/+$/, '');
  const kind = dirKind(d);
  if (kind === 'rel') d = d.replace(/^\.\//, '');
  if (kind === 'abs' && isSystemDir(d)) return { error: 'must not be a system directory or a top-level directory' };
  return d || { error: 'must be a non-empty string' };
}

/** Keys that change automatic behaviour (what runs, when, how often): honoured from the user config only. */
export const USER_ONLY_KEYS = ['mode', 'remindAt', 'autoAt', 'contextWindow', 'continue', 'continueMode', 'maxChain', 'gitnexusIndex'] as const;

/** Warnings can reach model-visible output: no control characters, bounded length. */
export function sanitizeText(s: string, max = 200): string {
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');
  return t.length > max ? `${t.slice(0, max)}...` : t;
}

/** Key names are echoed in warnings: keep only [A-Za-z0-9_.-]. */
const safeKey = (k: string): string => k.replace(/[^\w.-]/g, '?').slice(0, 40);

export interface ValidateOptions {
  /** project config: untrusted. Behaviour keys are ignored; handoffDir must be relative and stay inside the repo. */
  project?: boolean;
  /** used to reject sensitive absolute handoffDir values (user config) */
  home?: string;
  claudeDirs?: string[];
  /** repo the project config belongs to */
  projectDir?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Validates one raw config object; returns only valid keys plus warnings. */
export function validateConfig(rawIn: unknown, source: string, opts: ValidateOptions = {}): { value: Partial<Config>; warnings: string[] } {
  const warnings: string[] = [];
  const value: Partial<Config> = {};
  const src = sanitizeText(source, 160);
  if (!isObj(rawIn)) return { value, warnings: [`${src}: must be a JSON object, ignored`] };
  const bad = (k: string, why: string) => warnings.push(sanitizeText(`${src}: "${safeKey(k)}" ${why}, using default`));
  const raw: Record<string, unknown> = { ...rawIn };
  const known = new Set(Object.keys(DEFAULTS));
  for (const k of Object.keys(raw)) if (!known.has(k)) warnings.push(sanitizeText(`${src}: unknown key "${safeKey(k)}" ignored`));
  if (opts.project) {
    // untrusted file: drop behaviour keys before any validation so they can never take effect
    // (raw is already a private copy)
    for (const k of USER_ONLY_KEYS) {
      if (!(k in raw)) continue;
      warnings.push(sanitizeText(`${src}: "${k}" is only honoured in the user config (~/.claude/session-handoff.json), ignored in the project config`));
      delete raw[k];
    }
  }

  const oneOf = <T extends string>(k: 'mode' | 'gitnexusIndex' | 'language' | 'continueMode', allowed: readonly T[]) => {
    if (!(k in raw)) return;
    if (typeof raw[k] === 'string' && (allowed as readonly string[]).includes(raw[k] as string)) (value as Record<string, unknown>)[k] = raw[k];
    else bad(k, `must be one of ${allowed.join('|')}`);
  };
  const pct = (k: 'remindAt' | 'autoAt') => {
    if (!(k in raw)) return;
    const v = raw[k];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 100) value[k] = v;
    else bad(k, 'must be a number in (0,100]');
  };
  const bool = (k: 'continue' | 'perSubmodule') => {
    if (!(k in raw)) return;
    if (typeof raw[k] === 'boolean') value[k] = raw[k] as boolean;
    else bad(k, 'must be true or false');
  };

  oneOf('mode', ['off', 'remind', 'auto'] as const);
  oneOf('gitnexusIndex', ['off', 'auto'] as const);
  oneOf('language', ['auto', 'vi', 'en'] as const);
  oneOf('continueMode', ['headless', 'terminal'] as const);
  pct('remindAt');
  pct('autoAt');
  bool('continue');
  bool('perSubmodule');

  const intIn = (k: 'archiveAfterDays' | 'maxHandoffTokens', min: number, max: number) => {
    if (!(k in raw)) return;
    const v = raw[k];
    if (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max) value[k] = v;
    else bad(k, `must be an integer ${min}..${max}`);
  };
  intIn('archiveAfterDays', 1, 3650);
  intIn('maxHandoffTokens', 500, 50000);
  if ('maxChain' in raw) {
    const v = raw.maxChain;
    if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 20) value.maxChain = v;
    else bad('maxChain', 'must be an integer 1..20');
  }
  if ('contextWindow' in raw) {
    const v = raw.contextWindow;
    const okNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 1000;
    if (okNum(v)) value.contextWindow = v;
    else if (isObj(v) && Object.values(v).length > 0 && Object.values(v).every(okNum)) value.contextWindow = v as Record<string, number>;
    else bad('contextWindow', 'must be a number >= 1000 or a { "<model substring>": number } table');
  }
  if ('handoffDir' in raw) {
    const r = normalizeHandoffDir(raw.handoffDir);
    if (typeof r !== 'string') bad('handoffDir', r.error);
    else if (opts.project) {
      const full = opts.projectDir ? path.join(opts.projectDir, ...r.split('/')) : null;
      if (dirKind(r) !== 'rel') bad('handoffDir', 'must be a relative path inside the repo in the project config (absolute and ~ paths are user-config only)');
      else if (opts.projectDir && full && (!isInsideDir(full, opts.projectDir) || isInsideDir(full, path.join(opts.projectDir, '.git')) || /^\.git(\/|$)/i.test(r))) bad('handoffDir', 'must stay inside the repo and outside .git');
      else value.handoffDir = r;
    } else if (dirKind(r) !== 'rel' && opts.home) {
      const abs = dirKind(r) === 'home' ? path.join(opts.home, ...r.slice(1).split('/').filter(Boolean)) : path.resolve(r);
      const why = sensitiveDirReason(abs, opts.home, opts.claudeDirs ?? []);
      if (why) bad('handoffDir', `must not be a sensitive location (${why})`);
      else value.handoffDir = r;
    } else value.handoffDir = r;
  }
  return { value, warnings };
}

function readLayer(file: string, opts: ValidateOptions): { value: Partial<Config>; warnings: string[] } | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null; // missing file is normal
  }
  try {
    return validateConfig(JSON.parse(text.replace(/^﻿/, '')), file, opts);
  } catch (e) {
    return { value: {}, warnings: [sanitizeText(`${file}: invalid JSON (${(e as Error).message}), ignored`)] };
  }
}

export interface LoadedConfig {
  config: Config;
  warnings: string[];
  sources: string[];
}

export function loadConfig(projectDir: string, env: NodeJS.ProcessEnv = process.env): LoadedConfig {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const layers: [string, ValidateOptions][] = [
    [path.join(claudeHome(env), CONFIG_FILE), { home, claudeDirs: [claudeHome(env)] }],
    [path.join(projectDir, '.claude', CONFIG_FILE), { project: true, projectDir }],
  ];
  let config: Config = { ...DEFAULTS };
  const warnings: string[] = [];
  const sources: string[] = [];
  for (const [f, o] of layers) {
    const layer = readLayer(f, o);
    if (!layer) continue;
    sources.push(f);
    warnings.push(...layer.warnings);
    config = { ...config, ...layer.value };
  }
  if (config.remindAt >= config.autoAt) {
    warnings.push(`remindAt (${config.remindAt}) must be lower than autoAt (${config.autoAt}), using defaults for both`);
    config.remindAt = DEFAULTS.remindAt;
    config.autoAt = DEFAULTS.autoAt;
  }
  return { config, warnings, sources };
}

export function contextWindowFor(config: Pick<Config, 'contextWindow'>, model: string | undefined): number {
  const cw = config.contextWindow;
  if (typeof cw === 'number') return cw;
  if (model) {
    // longest matching substring wins
    const hit = Object.keys(cw)
      .filter((k) => k !== 'default' && model.toLowerCase().includes(k.toLowerCase()))
      .sort((a, b) => b.length - a.length)[0];
    if (hit) return cw[hit];
  }
  return cw.default ?? (DEFAULTS.contextWindow as number);
}
