// Reads ONLY numeric usage fields from the tail of a transcript (JSONL). Conversation text is parsed in
// memory by JSON.parse (unavoidable) but never copied into the result, logged or written anywhere.
import fs from 'node:fs';

export interface LatestUsage {
  tokens: number;
  model?: string;
  timestamp?: string;
  bytesRead: number;
}

const INITIAL = 256 * 1024;
const MAX = 16 * 1024 * 1024;

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** Extracts usage from one parsed transcript entry, or null when it is not a main-chain assistant call. */
export function usageOfEntry(o: unknown): Omit<LatestUsage, 'bytesRead'> | null {
  if (typeof o !== 'object' || o === null) return null;
  const e = o as { type?: unknown; isSidechain?: unknown; timestamp?: unknown; message?: { model?: unknown; usage?: Record<string, unknown> } };
  if (e.type !== 'assistant' || e.isSidechain === true) return null;
  const u = e.message?.usage;
  if (typeof u !== 'object' || u === null) return null;
  const model = typeof e.message?.model === 'string' ? e.message.model : undefined;
  if (model === '<synthetic>') return null;
  const tokens = num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
  if (tokens === 0) return null;
  return { tokens, model, timestamp: typeof e.timestamp === 'string' ? e.timestamp : undefined };
}

export function readLatestUsage(file: string, opts: { initial?: number; max?: number } = {}): LatestUsage | null {
  const max = opts.max ?? MAX;
  let want = opts.initial ?? INITIAL;
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const size = fs.fstatSync(fd).size;
    for (;;) {
      const len = Math.min(want, size);
      const start = size - len;
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, start);
      let lines = buf.toString('utf8').split('\n');
      if (start > 0) lines = lines.slice(1); // first line is probably cut in the middle
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue; // corrupt or partially written line
        }
        const u = usageOfEntry(parsed);
        if (u) return { ...u, bytesRead: len };
      }
      if (start === 0 || want >= max) return null;
      want *= 2;
    }
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}
