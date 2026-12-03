import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SENTINEL = 'SENTINEL_SECRET_CONVERSATION_TEXT_9f3a';

export function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sh-test-'));
}

export function write(file: string, text: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

export function assistant(tokens: number, extra: Record<string, unknown> = {}, model = 'claude-test-1'): string {
  return JSON.stringify({
    type: 'assistant',
    isSidechain: false,
    timestamp: '2026-01-01T00:00:00Z',
    message: {
      model,
      content: [{ type: 'text', text: SENTINEL }],
      usage: { input_tokens: 10, cache_read_input_tokens: tokens - 30, cache_creation_input_tokens: 20, output_tokens: 999 },
    },
    ...extra,
  });
}

export const userLine = () => JSON.stringify({ type: 'user', message: { role: 'user', content: SENTINEL } });

export function transcript(dir: string, lines: string[], name = 't.jsonl'): string {
  return write(path.join(dir, name), lines.join('\n') + '\n');
}

/** A throwaway env that isolates config/state from the developer machine. */
export function isolatedEnv(root: string): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, CLAUDE_CONFIG_DIR: path.join(root, 'home'), HOME: path.join(root, 'userhome'), USERPROFILE: path.join(root, 'userhome'), SESSION_HANDOFF_STATE_DIR: path.join(root, 'state') };
}

export function readAllFiles(dir: string): string {
  let out = '';
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    out += e.isDirectory() ? readAllFiles(p) : fs.readFileSync(p, 'utf8');
  }
  return out;
}
