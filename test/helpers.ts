import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SENTINEL = 'SENTINEL_SECRET_CONVERSATION_TEXT_9f3a';

// ---- test hygiene -------------------------------------------------------------------------------------------
// Every temp directory is created through tmp() and remembered. When the test process exits (pass or fail) exactly
// the directories THIS process created are removed; nothing is ever deleted by name pattern. node:test runs each
// test file in its own process, and this module is loaded by each of them, so every file cleans up after itself.
const created: string[] = [];

/** Removes every directory this process created. Returns the ones that could not be removed. */
export function cleanupTemp(): string[] {
  const left: string[] = [];
  for (const dir of created.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* reported below */
    }
    if (fs.existsSync(dir)) left.push(dir);
  }
  return left;
}

export function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-test-'));
  created.push(dir);
  return dir;
}

/** Files under the user's REAL ~/.claude/session-handoff (tests must never write there). state.json belongs to live hooks. */
function realHomeListing(): Set<string> {
  const root = path.join(os.homedir(), '.claude', 'session-handoff');
  const out = new Set<string>();
  const walk = (d: string) => {
    try {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const f = path.join(d, e.name);
        if (e.isDirectory()) walk(f);
        else if (e.name !== 'state.json' && !e.name.endsWith('.tmp')) out.add(f);
      }
    } catch {
      /* directory does not exist */
    }
  };
  walk(root);
  return out;
}

const homeBefore = realHomeListing();

process.on('exit', () => {
  const left = cleanupTemp();
  const leaked = [...realHomeListing()].filter((f) => !homeBefore.has(f));
  if (left.length) process.stderr.write(`TEST HYGIENE: could not remove temp directories: ${left.join(', ')}\n`);
  if (leaked.length) process.stderr.write(`TEST HYGIENE: tests wrote into the real home: ${leaked.join(', ')}\n`);
  if (left.length || leaked.length) process.exitCode = 1;
});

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
