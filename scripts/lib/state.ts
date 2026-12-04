// Persistent state outside any repo: which thresholds already fired per session, chain fingerprints.
import fs from 'node:fs';
import path from 'node:path';
import { claudeHome } from './config.ts';

export interface SessionState {
  ts: number;
  fired: { remind?: number; auto?: number };
  last?: { pct: number; tokens: number; ts: number };
  check?: { ts: number; size: number }; // last PostToolUse transcript read (throttle)
  pending?: string; // remind text to hand to Claude on the next UserPromptSubmit (numbers only)
}
export interface ChainState {
  ts: number;
  fingerprint?: string;
}
export interface State {
  sessions: Record<string, SessionState>;
  chains: Record<string, ChainState>;
}

const MAX_AGE_MS = 14 * 24 * 3600 * 1000;
const MAX_SESSIONS = 200;
export const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;

export function stateFile(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.SESSION_HANDOFF_STATE_DIR || path.join(claudeHome(env), 'session-handoff');
  return path.join(dir, 'state.json');
}

const empty = (): State => ({ sessions: Object.create(null), chains: Object.create(null) });

export function loadState(file: string): State {
  const st = empty();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [k, v] of Object.entries(raw.sessions ?? {})) if (SAFE_ID.test(k)) st.sessions[k] = v as SessionState;
    for (const [k, v] of Object.entries(raw.chains ?? {})) if (SAFE_ID.test(k)) st.chains[k] = v as ChainState;
  } catch {
    /* missing or corrupt: start fresh */
  }
  return st;
}

export function pruneState(st: State, now = Date.now()): void {
  for (const m of [st.sessions, st.chains] as Record<string, { ts: number }>[]) {
    for (const [k, v] of Object.entries(m)) if (!(now - v.ts < MAX_AGE_MS)) delete m[k];
  }
  const ids = Object.keys(st.sessions);
  if (ids.length > MAX_SESSIONS) {
    ids
      .sort((a, b) => st.sessions[a].ts - st.sessions[b].ts)
      .slice(0, ids.length - MAX_SESSIONS)
      .forEach((k) => delete st.sessions[k]);
  }
}

export function saveState(file: string, st: State): void {
  pruneState(st);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(st));
  fs.renameSync(tmp, file);
}
