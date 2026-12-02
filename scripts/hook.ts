// Hook entry (Stop and UserPromptSubmit). Reads JSON from stdin, prints at most one JSON object to stdout.
// Never throws, always exits 0; never prints conversation content.
import path from 'node:path';
import { loadConfig } from './lib/config.ts';
import { parseChainEnv } from './lib/chain.ts';
import { evaluate } from './lib/decide.ts';
import type { HookInput } from './lib/decide.ts';
import { loadState, saveState, stateFile } from './lib/state.ts';
import { readLatestUsage } from './lib/usage.ts';

export interface HookResult {
  stdout: string;
}

export function runHook(rawInput: string, env: NodeJS.ProcessEnv = process.env): HookResult {
  let input: HookInput = {};
  try {
    const parsed = JSON.parse(rawInput);
    if (typeof parsed === 'object' && parsed !== null) input = parsed as HookInput;
  } catch {
    return { stdout: '' };
  }
  try {
    const projectDir = env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
    const { config, warnings } = loadConfig(projectDir, env);
    const warn = warnings.length ? `session-handoff config warnings: ${warnings.join(' | ')}` : '';
    let out: Record<string, unknown> | null = null;
    if (config.mode !== 'off' && typeof input.transcript_path === 'string') {
      const usage = readLatestUsage(input.transcript_path);
      if (usage) {
        const file = stateFile(env);
        const state = loadState(file);
        const ev = evaluate({
          input,
          config,
          state,
          usage,
          pluginRoot: env.CLAUDE_PLUGIN_ROOT || path.resolve(import.meta.dirname, '..'),
          chain: parseChainEnv(env),
        });
        out = ev.output;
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
  const r = runHook(await readStdin());
  if (r.stdout) process.stdout.write(r.stdout + '\n');
  process.exit(0);
}
