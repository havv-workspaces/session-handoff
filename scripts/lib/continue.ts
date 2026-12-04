// Interactive continuation: a fixed launcher script next to the handoff, opened by the OS terminal.
// No generated text ever reaches argv or a shell: the launcher holds a constant command, and the only
// variable parts (paths, chain id) are checked against a conservative allow-list before being written.
import fs from 'node:fs';
import path from 'node:path';
import { childProcess } from './lazy.ts';
import type { SpawnOptions } from 'node:child_process';
import { CHAIN_ENV, isSafePath } from './chain.ts';
import type { ChainInfo, SpawnFn, SpawnedChild } from './chain.ts';
import { whichExe } from './gitnexus.ts';

export function launcherExt(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'cmd' : platform === 'darwin' ? 'command' : 'sh';
}

/** Short fixed starting prompt; the only variable part is a checked path. */
export function startPrompt(resumeFile: string): string {
  return `Continue the previous session. Read ${resumeFile} and follow it.`;
}

export interface LauncherInput {
  platform: NodeJS.Platform;
  cwd: string; // scopeRoot
  resumeFile: string;
  chain: ChainInfo | null; // null: start a fresh chain (no env line)
  nextDepth: number;
}

/** Returns the launcher text, or null when a path is not safe to embed. */
export function launcherContent(i: LauncherInput): string | null {
  if (!isSafePath(i.cwd) || !isSafePath(i.resumeFile)) return null;
  const prompt = startPrompt(i.resumeFile);
  const env = i.chain ? `${CHAIN_ENV}=${i.chain.chainId}:${i.nextDepth}` : null;
  if (i.platform === 'win32') {
    return ['@echo off', `cd /d "${i.cwd}"`, ...(env ? [`set ${env}`] : []), `call claude "${prompt}"`, ''].join('\r\n');
  }
  return ['#!/bin/sh', `cd '${i.cwd}' || exit 1`, ...(env ? [`export ${env}`] : []), `exec claude '${prompt}'`, ''].join('\n');
}

/** Writes <handoff>.continue.<ext> next to the handoff. Returns its path, or null (with reason) when unsafe. */
export function writeLauncher(handoffFile: string, i: LauncherInput): { file: string | null; reason?: string } {
  const text = launcherContent(i);
  if (text === null) return { file: null, reason: 'a path contains characters that are unsafe in a launcher script' };
  const file = handoffFile.replace(/\.md$/, `.continue.${launcherExt(i.platform)}`);
  if (!isSafePath(file)) return { file: null, reason: 'launcher path is unsafe' };
  fs.writeFileSync(file, text);
  if (i.platform !== 'win32') fs.chmodSync(file, 0o755);
  return { file };
}

export interface Opener {
  command: string;
  args: string[];
}

const LINUX_TERMINALS: [string, string[]][] = [
  ['x-terminal-emulator', ['-e']],
  ['gnome-terminal', ['--']],
  ['konsole', ['-e']],
  ['xterm', ['-e']],
];

/** First usable OS terminal opener for the launcher (argv only, no shell), or null. */
export function terminalOpener(platform: NodeJS.Platform, launcher: string, which: (name: string) => string | null, env: NodeJS.ProcessEnv = process.env): Opener | null {
  if (!isSafePath(launcher)) return null;
  if (platform === 'win32') return { command: env.ComSpec || 'cmd.exe', args: ['/d', '/c', 'start', '', launcher] };
  if (platform === 'darwin') {
    const open = which('open');
    return open ? { command: open, args: ['-a', 'Terminal', launcher] } : null;
  }
  for (const [name, pre] of LINUX_TERMINALS) {
    const exe = which(name);
    if (exe) return { command: exe, args: [...pre, launcher] };
  }
  return null;
}

export function openTerminal(o: Opener, spawnFn: SpawnFn = (c, a, o) => childProcess().spawn(c, a, o) as unknown as SpawnedChild): { started: boolean; reason?: string } {
  try {
    const options: SpawnOptions = { shell: false, detached: true, stdio: 'ignore' };
    spawnFn(o.command, o.args, options).unref();
    return { started: true };
  } catch (e) {
    return { started: false, reason: (e as Error).message };
  }
}

export const defaultWhich = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => (name: string): string | null => {
  const p = whichExe(name, env, platform);
  return p ? path.resolve(p) : null;
};
