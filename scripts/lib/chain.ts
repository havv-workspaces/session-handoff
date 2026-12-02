// Chained sessions: depth tracking, safety limits and spawning of the next headless session.
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { whichExe } from './gitnexus.ts';
import type { State } from './state.ts';

export const CHAIN_ENV = 'SESSION_HANDOFF_CHAIN';

export interface ChainInfo {
  chainId: string;
  depth: number; // 0 = the original session
}

export function parseChainEnv(env: NodeJS.ProcessEnv = process.env): ChainInfo | null {
  const m = /^([A-Za-z0-9_-]{1,100}):(\d{1,3})$/.exec(env[CHAIN_ENV] ?? '');
  return m ? { chainId: m[1], depth: Number(m[2]) } : null;
}

export function currentChain(env: NodeJS.ProcessEnv = process.env): ChainInfo {
  return parseChainEnv(env) ?? { chainId: crypto.randomUUID(), depth: 0 };
}

export type FingerprintFn = (cwd: string) => string | null;

/** Hash of `git status --porcelain` + HEAD; says nothing about conversation content. */
export const gitFingerprint: FingerprintFn = (cwd) => {
  const run = (args: string[]) => spawnSync('git', args, { cwd, shell: false, encoding: 'utf8', timeout: 15000 });
  const st = run(['status', '--porcelain']);
  if (st.status !== 0) return null;
  const head = run(['rev-parse', 'HEAD']);
  return crypto.createHash('sha1').update(st.stdout).update('\0').update(head.stdout ?? '').digest('hex');
};

export interface Decision {
  action: 'spawn' | 'stop';
  reason: string;
  chain: ChainInfo;
  nextDepth: number;
}

/** maxChain = max number of sessions in one chain (original included). Mutates state to record the fingerprint. */
export function decideContinue(o: { continue: boolean; maxChain: number; chain: ChainInfo; state: State; fingerprint: string | null }): Decision {
  const { chain } = o;
  const nextDepth = chain.depth + 1;
  const stop = (reason: string): Decision => ({ action: 'stop', reason, chain, nextDepth });
  const prev = o.state.chains[chain.chainId];
  const unchanged = chain.depth > 0 && o.fingerprint !== null && prev?.fingerprint === o.fingerprint;
  o.state.chains[chain.chainId] = { ts: Date.now(), fingerprint: o.fingerprint ?? prev?.fingerprint };
  if (!o.continue) return stop('continue is disabled in config');
  if (nextDepth >= o.maxChain) return stop(`maxChain reached (${nextDepth} of ${o.maxChain} sessions); continue manually with the resume prompt`);
  if (unchanged) return stop('no repository changes since the previous handoff in this chain; stopping to avoid a loop');
  return { action: 'spawn', reason: 'ok', chain, nextDepth };
}

export function buildResumePrompt(handoffFile: string, sharedFile: string): string {
  return `Continue the previous session. First read the handoff file ${handoffFile} and the shared handoff ${sharedFile} (if it exists), then follow the "Resume prompt" and "Next steps" sections. Do not redo work marked done.`;
}

export interface SpawnSpec {
  command: string;
  args: string[];
  options: SpawnOptions;
}

export function buildSpawnSpec(o: { cwd: string; prompt: string; chain: ChainInfo; nextDepth: number; command?: string; env?: NodeJS.ProcessEnv }): SpawnSpec {
  return {
    command: o.command ?? 'claude',
    args: ['-p', o.prompt], // prompt is one argv element; no shell ever parses it
    options: {
      cwd: o.cwd,
      shell: false,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...(o.env ?? process.env), [CHAIN_ENV]: `${o.chain.chainId}:${o.nextDepth}` },
    },
  };
}

export type SpawnFn = (command: string, args: string[], options: SpawnOptions) => Pick<ChildProcess, 'unref' | 'pid'>;

export function launch(spec: SpawnSpec, spawnFn: SpawnFn = spawn as SpawnFn): { started: boolean; reason?: string; pid?: number } {
  // A .cmd/.bat shim would need cmd.exe, which re-parses the prompt: refuse instead of risking injection.
  if (/\.(cmd|bat)$/i.test(spec.command)) return { started: false, reason: `${spec.command} is a shell shim; install the native claude executable or continue manually` };
  try {
    const child = spawnFn(spec.command, spec.args, spec.options);
    child.unref();
    return { started: true, pid: child.pid };
  } catch (e) {
    return { started: false, reason: (e as Error).message };
  }
}

export function resolveClaude(env: NodeJS.ProcessEnv = process.env): string {
  return whichExe('claude', env) ?? 'claude';
}
