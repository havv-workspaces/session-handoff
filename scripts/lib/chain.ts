// Chained sessions: depth tracking, safety limits and spawning of the next headless session.
import fs from 'node:fs';
import path from 'node:path';
import { childProcess, nodeCrypto } from './lazy.ts';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { whichExe } from './gitnexus.ts';
import { openAppendSafe } from './pathutil.ts';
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
  return parseChainEnv(env) ?? { chainId: nodeCrypto().randomUUID(), depth: 0 };
}

export type FingerprintFn = (cwd: string) => string | null;

/** Hash of `git status --porcelain` + HEAD; says nothing about conversation content. */
export const gitFingerprint: FingerprintFn = (cwd) => {
  const run = (args: string[]) => childProcess().spawnSync('git', args, { cwd, shell: false, encoding: 'utf8', timeout: 15000 });
  const st = run(['status', '--porcelain']);
  if (st.status !== 0) return null;
  const head = run(['rev-parse', 'HEAD']);
  return nodeCrypto().createHash('sha1').update(st.stdout).update('\0').update(head.stdout ?? '').digest('hex');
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

export function buildResumePrompt(handoffFile: string, sharedFile: string, cliPath?: string): string {
  const stale = cliPath
    ? ` Before relying on any decision, run \`node "${cliPath}" stale --file "${handoffFile}"\` (and for the shared file: \`stale --file "${sharedFile}"\`); treat every decision it flags as "needs re-verification before relying on it".`
    : '';
  return (
    `Continue the previous session. First read the handoff file ${handoffFile} and the shared handoff ${sharedFile} (if it exists), then follow the "Resume prompt" and "Next steps" sections. Do not redo work marked done.` +
    stale +
    ' Rely only on decisions marked [active]; skip [superseded] and [rejected] ones except for their one-line summaries; do not read the archive/ folder.'
  );
}

export interface SpawnSpec {
  command: string;
  args: string[]; // constant, never contains generated text
  stdinText: string; // the resume prompt, delivered through stdin
  options: SpawnOptions;
  logFile?: string; // child stdout+stderr are appended here
  logHeader?: string; // first lines of the log: metadata only, never the prompt or the environment
}

export const MAX_LOG_BYTES = 5 * 1024 * 1024;

// Characters allowed in an executable path that may be run through a shell (.cmd/.bat shim on Windows).
const SHELL_SAFE_PATH = /^[A-Za-z0-9 _.:\\/-]+$/;
const CLAUDE_ARGS = ['-p'];

/** True when a path has no shell/batch metacharacters (& % ^ " ( ) ` $ ; ' ! ...), so it can sit inside a quoted line. */
export const isSafePath = (p: string): boolean => SHELL_SAFE_PATH.test(p);

/** Decides how an already-resolved claude executable may be started. null = refuse. */
export function checkExecutable(command: string | null, platform: NodeJS.Platform = process.platform): { shell: boolean; reason?: string } | null {
  if (!command || !path.isAbsolute(command)) return null;
  if (/\.(cmd|bat)$/i.test(command)) {
    if (platform !== 'win32' || !SHELL_SAFE_PATH.test(command)) return null;
    return { shell: true };
  }
  return { shell: false };
}

export function buildSpawnSpec(o: { cwd: string; promptText: string; chain: ChainInfo; nextDepth: number; command: string; shell?: boolean; env?: NodeJS.ProcessEnv; logFile?: string; now?: Date }): SpawnSpec {
  return {
    logFile: o.logFile,
    logHeader: `[session-handoff] ${(o.now ?? new Date()).toISOString()} chainId=${o.chain.chainId} depth=${o.nextDepth} cwd=${o.cwd} command=${o.command} ${CLAUDE_ARGS.join(' ')} (prompt via stdin)\n`,
    command: o.shell ? '"' + o.command + '"' : o.command, // quoted only for the shell case; path was validated by checkExecutable
    args: [...CLAUDE_ARGS],
    stdinText: o.promptText, // prompt travels via stdin: no shell or argv parsing ever sees it
    options: {
      cwd: o.cwd,
      shell: o.shell === true,
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
      windowsHide: true,
      env: { ...(o.env ?? process.env), [CHAIN_ENV]: o.chain.chainId + ':' + o.nextDepth },
    },
  };
}

export type SpawnedChild = Pick<ChildProcess, 'unref' | 'pid'> & { stdin?: { end(data: string): unknown; on?: (ev: string, cb: () => void) => unknown } | null };
export type SpawnFn = (command: string, args: string[], options: SpawnOptions) => SpawnedChild;

/** Keeps the log bounded: a log over the limit is moved to <file>.1 (replacing an older .1) before appending. */
export function rotateLog(file: string, max = MAX_LOG_BYTES): void {
  try {
    if (fs.statSync(file).size > max) fs.renameSync(file, `${file}.1`);
  } catch {
    /* no log yet */
  }
}

export function launch(spec: SpawnSpec, spawnFn: SpawnFn = (c, a, o) => childProcess().spawn(c, a, o) as unknown as SpawnedChild): { started: boolean; reason?: string; pid?: number } {
  let fd: number | undefined;
  try {
    const options = { ...spec.options };
    if (spec.logFile) {
      rotateLog(spec.logFile);
      fd = openAppendSafe(spec.logFile);
      fs.writeSync(fd, spec.logHeader ?? '');
      options.stdio = ['pipe', fd, fd];
    }
    const child = spawnFn(spec.command, spec.args, options);
    child.stdin?.on?.('error', () => {}); // child may exit before reading
    child.stdin?.end(spec.stdinText);
    child.unref();
    return { started: true, pid: child.pid };
  } catch (e) {
    return { started: false, reason: (e as Error).message };
  } finally {
    if (fd !== undefined) fs.closeSync(fd); // the child keeps its own duplicate
  }
}

export function resolveClaude(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const p = whichExe('claude', env, platform);
  return p ? path.resolve(p) : null;
}
