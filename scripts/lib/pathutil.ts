// Path comparison and safe-write helpers shared by the CLI, the hygiene commands and the hook.
// Comparison goes through realpath (so symlinks/junctions cannot smuggle a path out of a directory) and is
// case-insensitive on win32 only.
import fs from 'node:fs';
import path from 'node:path';

/** realpath of the nearest existing ancestor plus the not-yet-existing tail (fallback: path.resolve). */
export function realish(p: string): string {
  const abs = path.resolve(p);
  const tail: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...tail.reverse());
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return abs;
      tail.push(path.basename(cur));
      cur = up;
    }
  }
}

const fold = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);

/** True when both paths denote the same location (realpath, case-insensitive on win32). */
export function samePath(a: string, b: string): boolean {
  return fold(realish(a)) === fold(realish(b));
}

/** True when `file` is inside `dir` (never equal). `direct` additionally requires a direct child. */
export function isInsideDir(file: string, dir: string, opts: { direct?: boolean } = {}): boolean {
  const rel = path.relative(fold(realish(dir)), fold(realish(file)));
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return false;
  return opts.direct ? !rel.includes(path.sep) : true;
}

/** True when the path exists as a symbolic link or junction (does not follow it). */
export function isLink(file: string): boolean {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Writes via a temp file in the same directory + rename; refuses when the target is a symlink/junction. */
export function writeFileSafe(file: string, data: string, mode?: number): void {
  if (isLink(file)) throw new Error(`refusing to write through a symlink: ${file}`);
  const tmpFile = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmpFile, data, { flag: 'wx', mode });
    fs.renameSync(tmpFile, file);
  } catch (e) {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      /* nothing to clean */
    }
    throw e;
  }
}

/** Opens a file for appending; refuses symlinks (lstat, plus O_NOFOLLOW where the OS has it). Caller closes the fd. */
export function openAppendSafe(file: string): number {
  if (isLink(file)) throw new Error(`refusing to append through a symlink: ${file}`);
  const c = fs.constants;
  return fs.openSync(file, c.O_WRONLY | c.O_APPEND | c.O_CREAT | (c.O_NOFOLLOW ?? 0), 0o644);
}

const SENSITIVE_UNDER_CLAUDE = ['commands', 'skills', 'agents', 'hooks', 'plugins'];
const SENSITIVE_UNDER_HOME = ['.ssh', '.config', '.aws', '.gnupg'];

/** Why `dir` (absolute) must never receive handoff files, or null. Matches the same locations under any path resolving there. */
export function sensitiveDirReason(dir: string, home: string, claudeDirs: string[]): string | null {
  const real = realish(dir);
  const within = (root: string) => {
    const r = realish(root);
    return fold(real) === fold(r) || isInsideDir(real, r);
  };
  const claudes = [...new Set([path.join(home, '.claude'), ...claudeDirs])];
  for (const c of claudes) {
    for (const s of SENSITIVE_UNDER_CLAUDE) if (within(path.join(c, s))) return `inside ${path.join('~', '.claude', s)}`;
    const rel = path.relative(fold(realish(c)), fold(real));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && /^settings[^\\/]*\.json(?:[\\/]|$)/i.test(rel)) return 'inside a Claude settings file';
  }
  for (const s of SENSITIVE_UNDER_HOME) if (within(path.join(home, s))) return `inside ${path.join('~', s)}`;
  return null;
}
