// Hook entry (Stop, UserPromptSubmit, PostToolUse, PreCompact, SessionEnd). Reads JSON from stdin, prints at most
// one JSON object to stdout. Never throws, always exits 0; never prints conversation content.
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './lib/config.ts';
import { parseChainEnv } from './lib/chain.ts';
import { evaluate } from './lib/decide.ts';
import type { HookInput } from './lib/decide.ts';
import { safetyNet } from './lib/snapshot.ts';
import type { GitFn } from './lib/snapshot.ts';
import { loadState, saveState, stateFile } from './lib/state.ts';
import { readLatestUsage } from './lib/usage.ts';

export interface HookResult {
  stdout: string;
}

// PostToolUse runs after every tool call: only look at the transcript when enough time AND data have accumulated.
export const THROTTLE_MS = 5000;
export const THROTTLE_BYTES = 20 * 1024;

export function runHook(rawInput: string, env: NodeJS.ProcessEnv = process.env, opts: { now?: number; git?: GitFn; home?: string } = {}): HookResult {
  let input: HookInput = {};
  try {
    const parsed = JSON.parse(rawInput);
    if (typeof parsed === 'object' && parsed !== null) input = parsed as HookInput;
  } catch {
    return { stdout: '' };
  }
  try {
    const now = opts.now ?? Date.now();
    const event = input.hook_event_name ?? 'Stop';
    const projectDir = env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
    const { config, warnings } = loadConfig(projectDir, env);
    const warn = warnings.length ? `session-handoff config warnings: ${warnings.join(' | ')}` : '';
    let out: Record<string, unknown> | null = null;

    if (event === 'PreCompact' || event === 'SessionEnd') {
      out = safetyNet({ input, config, now, git: opts.git, home: opts.home ?? env.HOME ?? env.USERPROFILE }).output;
    } else if (config.mode !== 'off' && typeof input.transcript_path === 'string') {
      const file = stateFile(env);
      const state = loadState(file);
      const sid = input.session_id;
      let size = 0;
      let skip = false;
      if (event === 'PostToolUse') {
        try {
          size = fs.statSync(input.transcript_path).size;
        } catch {
          skip = true;
        }
        const prev = sid ? state.sessions[sid]?.check : undefined;
        if (prev && (now - prev.ts < THROTTLE_MS || size - prev.size < THROTTLE_BYTES)) skip = true;
      }
      const usage = skip ? null : readLatestUsage(input.transcript_path);
      if (usage) {
        const ev = evaluate({
          input,
          config,
          state,
          usage,
          pluginRoot: env.CLAUDE_PLUGIN_ROOT || path.resolve(import.meta.dirname, '..'),
          chain: parseChainEnv(env),
          now,
        });
        out = ev.output;
        if (event === 'PostToolUse' && sid && state.sessions[sid]) state.sessions[sid].check = { ts: now, size };
        saveState(file, state);
      }
    }
    if (warn) {
      out = out ?? {};
      out.systemMessage = out.systemMessage ? `${warn}\n${out.systemMessage}` : warn;
    }
    return { stdout: out ? JSON.stringify(out) : '' };
  } catch (e) {
    process.stderr.write(`session-handoff hook error: ${(e as Error).message}\n`);
    return { stdout: '' };
  }
}

async function readStdin(limit = 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of process.stdin) {
    n += (c as Buffer).length;
    if (n > limit) break;
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  try {
    const r = runHook(await readStdin());
    if (r.stdout) process.stdout.write(r.stdout + '\n');
  } catch (e) {
    process.stderr.write(`session-handoff hook error: ${(e as Error).message}\n`);
  }
  process.exit(0);
}
