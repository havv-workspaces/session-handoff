// Config loading: defaults < ~/.claude/session-handoff.json < <project>/.claude/session-handoff.json.
// Never throws: invalid values fall back to defaults and are reported as warnings.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type Mode = 'off' | 'remind' | 'auto';
export type ContextWindow = number | Record<string, number>;

export interface Config {
  mode: Mode;
  remindAt: number;
  autoAt: number;
  contextWindow: ContextWindow;
  maxChain: number;
  continue: boolean;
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
  continue: false,
  handoffDir: '.claude/handoff',
  perSubmodule: false,
  gitnexusIndex: 'off',
  language: 'auto',
};

export function claudeHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Validates one raw config object; returns only valid keys plus warnings. */
export function validateConfig(raw: unknown, source: string): { value: Partial<Config>; warnings: string[] } {
  const warnings: string[] = [];
  const value: Partial<Config> = {};
  if (!isObj(raw)) return { value, warnings: [`${source}: must be a JSON object, ignored`] };
  const bad = (k: string, why: string) => warnings.push(`${source}: "${k}" ${why}, using default`);
  const known = new Set(Object.keys(DEFAULTS));
  for (const k of Object.keys(raw)) if (!known.has(k)) warnings.push(`${source}: unknown key "${k}" ignored`);

  const oneOf = <T extends string>(k: 'mode' | 'gitnexusIndex' | 'language', allowed: readonly T[]) => {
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
  pct('remindAt');
  pct('autoAt');
  bool('continue');
  bool('perSubmodule');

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
    const v = raw.handoffDir;
    if (typeof v === 'string' && v.trim() && !path.isAbsolute(v) && !/^[a-zA-Z]:/.test(v) && !v.split(/[\\/]/).includes('..')) {
      value.handoffDir = v.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    } else bad('handoffDir', 'must be a relative path without ".."');
  }
  return { value, warnings };
}

function readLayer(file: string): { value: Partial<Config>; warnings: string[] } | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null; // missing file is normal
  }
  try {
    return validateConfig(JSON.parse(text.replace(/^﻿/, '')), file);
  } catch (e) {
    return { value: {}, warnings: [`${file}: invalid JSON (${(e as Error).message}), ignored`] };
  }
}

export interface LoadedConfig {
  config: Config;
  warnings: string[];
  sources: string[];
}

export function loadConfig(projectDir: string, env: NodeJS.ProcessEnv = process.env): LoadedConfig {
  const files = [path.join(claudeHome(env), CONFIG_FILE), path.join(projectDir, '.claude', CONFIG_FILE)];
  let config: Config = { ...DEFAULTS };
  const warnings: string[] = [];
  const sources: string[] = [];
  for (const f of files) {
    const layer = readLayer(f);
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
