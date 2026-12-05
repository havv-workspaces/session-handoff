// Memory hygiene: budget, related, stale and prune. Everything is local and reads ONLY files inside the resolved
// handoff directory (never conversation content). Nothing here deletes a file: prune moves files to <dir>/archive/.
import fs from 'node:fs';
import path from 'node:path';
import { fullySuperseded, parseDecisions, activeAnchors } from './decisions.ts';
import { cleanArea, cleanTags, patchIndex, readIndex, SLUG } from './indexmd.ts';
import type { IndexRow } from './indexmd.ts';
import { childProcess } from './lazy.ts';
import { samePath } from './pathutil.ts';

/** Rough token estimate: characters / 3.2. An estimate, not a tokenizer. */
export const estTokens = (chars: number): number => Math.ceil(chars / 3.2);

const SIDECAR = /\.(snapshot\.md|next\.log(\.1)?|resume\.md|continue\.(cmd|command|sh))$/;
const DAY = 24 * 3600 * 1000;

/** Slugs of the handoff files (not index, shared, snapshots, resume prompts, logs, launchers, archive). */
export function listHandoffs(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.md') && e.name !== 'INDEX.md' && e.name !== '_shared.md' && !SIDECAR.test(e.name))
      .map((e) => e.name.slice(0, -3))
      .filter((s) => SLUG.test(s));
  } catch {
    return [];
  }
}

const readText = (f: string): string => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return '';
  }
};

// ---------------------------------------------------------------- budget

export interface BudgetEntry {
  file: string;
  bytes: number;
  tokens: number; // estimated
  over: boolean;
}

export function budget(dir: string, sharedFile: string | null, maxTokens: number) {
  const entries: BudgetEntry[] = listHandoffs(dir).map((slug) => {
    const file = path.join(dir, `${slug}.md`);
    const text = readText(file);
    const tokens = estTokens(text.length);
    return { file, bytes: Buffer.byteLength(text), tokens, over: tokens > maxTokens };
  });
  let shared: BudgetEntry | null = null;
  if (sharedFile && fs.existsSync(sharedFile)) {
    const text = readText(sharedFile);
    const tokens = estTokens(text.length);
    shared = { file: sharedFile, bytes: Buffer.byteLength(text), tokens, over: tokens > maxTokens };
  }
  const warnings = [...entries, ...(shared ? [shared] : [])].filter((e) => e.over).map((e) => `${path.basename(e.file)} is about ${e.tokens} tokens (estimate), over maxHandoffTokens=${maxTokens}`);
  return {
    maxHandoffTokens: maxTokens,
    note: 'tokens are estimated as characters / 3.2',
    handoffs: entries,
    shared,
    totalTokens: entries.reduce((n, e) => n + e.tokens, 0) + (shared?.tokens ?? 0),
    warnings,
    advice: warnings.length ? 'Fold superseded/done items into one-line entries, then run `prune` (dry run) to see what can be archived.' : null,
  };
}

// ---------------------------------------------------------------- related

export function related(dir: string, q: { tags?: string[]; area?: string; files?: string[] }) {
  const tags = cleanTags(q.tags);
  const area = cleanArea(q.area);
  const files = new Set(q.files ?? []);
  const filtered = tags.length > 0 || area !== '' || files.size > 0;
  const out: { slug: string; file: string; title: string; status: string; score: number; reasons: string[] }[] = [];
  for (const r of readIndex(dir)) {
    if (r.status === 'archived' || r.file.startsWith('archive/')) continue;
    const reasons: string[] = [];
    let score = 0;
    const tagHit = r.tags.filter((t) => tags.includes(t));
    if (tagHit.length) (score += tagHit.length), reasons.push(`tags: ${tagHit.join(',')}`);
    if (area && r.area && (r.area === area || r.area.startsWith(`${area}/`) || area.startsWith(`${r.area}/`))) (score += 2), reasons.push(`area: ${r.area}`);
    if (files.size) {
      const anchors = activeAnchors(parseDecisions(readText(path.join(dir, r.file))).decisions);
      const hit = anchors.filter((a) => files.has(a));
      if (hit.length) (score += hit.length), reasons.push(`anchors: ${hit.slice(0, 5).join(',')}`);
    }
    if (!filtered || score > 0) out.push({ slug: r.slug, file: path.join(dir, r.file), title: r.title, status: r.status, score, reasons });
  }
  return out.sort((a, b) => b.score - a.score);
}

// ---------------------------------------------------------------- stale

export interface GitRunResult {
  ok: boolean;
  stdout: string;
}
export type GitRun = (cwd: string, args: string[]) => GitRunResult;

/** Fixed-argv git (no shell). */
export const runGit: GitRun = (cwd, args) => {
  try {
    const r = childProcess().spawnSync('git', args, { cwd, shell: false, encoding: 'utf8', timeout: 20000 });
    return { ok: r.status === 0 && !r.error, stdout: r.stdout ?? '' };
  } catch {
    return { ok: false, stdout: '' };
  }
};

export type StaleStatus = 'ok' | 'maybe-stale' | 'unverifiable';

export interface StaleItem {
  file: string;
  id: string;
  text: string;
  status: StaleStatus;
  reason: string;
  changed?: { change: string; path: string }[];
  hint?: string;
}

function parseNameStatus(out: string): { change: string; path: string }[] {
  return out
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => {
      const parts = l.split('\t');
      return { change: parts[0], path: parts[parts.length - 1] };
    });
}

export function staleCheck(o: {
  files: { file: string; cwd: string }[]; // handoff files with the repo directory their anchors are relative to
  git?: GitRun;
  hint?: (head: string) => string | null; // optional GitNexus enrichment
}) {
  const git = o.git ?? runGit;
  const items: StaleItem[] = [];
  const unstructured: string[] = [];
  const hints = new Map<string, string | null>();
  for (const f of o.files) {
    const parsed = parseDecisions(readText(f.file));
    if (!parsed.structured) {
      unstructured.push(f.file);
      continue;
    }
    for (const d of parsed.decisions.filter((x) => x.status === 'active')) {
      const base = { file: f.file, id: d.id, text: d.text };
      if (!d.head || d.anchors.length === 0) {
        items.push({ ...base, status: 'unverifiable', reason: 'no anchor (policy or process decision): cannot be checked' });
        continue;
      }
      const diff = git(f.cwd, ['diff', '--name-status', `${d.head}..HEAD`, '--', ...d.anchors]);
      if (!diff.ok) {
        items.push({ ...base, status: 'unverifiable', reason: 'cannot check: no git repository or the anchor head is unknown here' });
        continue;
      }
      const changed = parseNameStatus(diff.stdout);
      if (changed.length === 0) {
        items.push({ ...base, status: 'ok', reason: 'anchor files unchanged since the anchor head' });
        continue;
      }
      const item: StaleItem = { ...base, status: 'maybe-stale', reason: 'possibly stale: anchor files changed or were deleted since the decision was saved; verify before relying on it', changed };
      if (o.hint) {
        if (!hints.has(d.head)) hints.set(d.head, o.hint(d.head));
        const h = hints.get(d.head);
        if (h) item.hint = `GitNexus (a hint only, the index may be out of date): ${h}`;
      }
      items.push(item);
    }
  }
  const count = (s: StaleStatus) => items.filter((i) => i.status === s).length;
  return {
    items,
    unstructured,
    summary: { ok: count('ok'), maybeStale: count('maybe-stale'), unverifiable: count('unverifiable') },
    note: 'Anchors are a hint, not proof: a decision can be stale without any anchor file changing, and policy decisions have no anchor.',
  };
}

// ---------------------------------------------------------------- prune

export interface PruneCandidate {
  file: string;
  kind: 'done-old' | 'superseded' | 'old-artifact' | 'sidecar-of-archived' | 'over-budget';
  reason: string;
  action: 'archive' | 'compact'; // compact = listed only; never moved by prune
}

function rowTime(r: IndexRow | undefined, file: string): number {
  const m = r && /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})Z$/.exec(r.updated);
  if (m) {
    const t = Date.parse(`${m[1]}T${m[2]}:00Z`);
    if (!Number.isNaN(t)) return t;
  }
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return Date.now();
  }
}

function uniqueDest(archiveDir: string, name: string, now: number): string {
  let dest = path.join(archiveDir, name);
  if (fs.existsSync(dest)) dest = path.join(archiveDir, `${new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${name}`);
  let n = 1;
  while (fs.existsSync(dest)) dest = path.join(archiveDir, `${n++}-${name}`);
  return dest;
}

/** Lists archive candidates; with confirm=true MOVES (never deletes) the `archive` ones into <dir>/archive/. */
export function prune(o: { dir: string; archiveAfterDays: number; maxHandoffTokens: number; confirm: boolean; now?: number }) {
  const now = o.now ?? Date.now();
  const rows = readIndex(o.dir);
  const byslug = new Map(rows.map((r) => [r.slug, r]));
  const candidates: PruneCandidate[] = [];
  const archivedSlugs = new Set<string>();
  for (const slug of listHandoffs(o.dir)) {
    const file = path.join(o.dir, `${slug}.md`);
    const row = byslug.get(slug);
    const age = (now - rowTime(row, file)) / DAY;
    const parsed = parseDecisions(readText(file));
    if (row?.status === 'done' && age >= o.archiveAfterDays) {
      candidates.push({ file, kind: 'done-old', reason: `status done, ${Math.floor(age)} days old (archiveAfterDays=${o.archiveAfterDays})`, action: 'archive' });
      archivedSlugs.add(slug);
    } else if (row?.status === 'superseded' || fullySuperseded(parsed)) {
      candidates.push({ file, kind: 'superseded', reason: row?.status === 'superseded' ? 'status superseded' : 'every decision is superseded or rejected', action: 'archive' });
      archivedSlugs.add(slug);
    } else {
      const tokens = estTokens(readText(file).length);
      if (tokens > o.maxHandoffTokens) candidates.push({ file, kind: 'over-budget', reason: `about ${tokens} tokens (estimate) > maxHandoffTokens=${o.maxHandoffTokens}; fold resolved items instead of archiving`, action: 'compact' });
    }
  }
  try {
    for (const e of fs.readdirSync(o.dir, { withFileTypes: true })) {
      if (!e.isFile() || !SIDECAR.test(e.name)) continue;
      const file = path.join(o.dir, e.name);
      const parent = e.name.replace(SIDECAR, '');
      if (archivedSlugs.has(parent)) {
        candidates.push({ file, kind: 'sidecar-of-archived', reason: `belongs to archived handoff ${parent}`, action: 'archive' });
        continue;
      }
      const age = (now - fs.statSync(file).mtimeMs) / DAY;
      if (age >= o.archiveAfterDays) candidates.push({ file, kind: 'old-artifact', reason: `${Math.floor(age)} days old (archiveAfterDays=${o.archiveAfterDays})`, action: 'archive' });
    }
  } catch {
    /* no directory yet */
  }
  const moved: { from: string; to: string }[] = [];
  if (o.confirm) {
    const archiveDir = path.join(o.dir, 'archive');
    for (const c of candidates.filter((x) => x.action === 'archive')) {
      // sources come from readdir of the handoff dir, so they are direct children; re-check anyway
      if (!samePath(path.dirname(c.file), o.dir)) continue;
      fs.mkdirSync(archiveDir, { recursive: true });
      const to = uniqueDest(archiveDir, path.basename(c.file), now);
      fs.renameSync(c.file, to);
      moved.push({ from: c.file, to });
    }
    const patches = moved
      .map((m) => ({ m, slug: path.basename(m.from).replace(/\.md$/, '') }))
      .filter((x) => archivedSlugs.has(x.slug) && path.basename(x.m.from) === `${x.slug}.md`)
      .map((x) => ({ slug: x.slug, status: 'archived', file: `archive/${path.basename(x.m.to)}` }));
    if (patches.length) patchIndex(o.dir, patches);
  }
  return {
    dryRun: !o.confirm,
    note: o.confirm ? 'Moved to archive/. Nothing was deleted; move files back to restore them.' : 'Dry run: nothing was moved. Re-run with --confirm to move the archive candidates into archive/. Nothing is ever deleted.',
    candidates,
    moved,
  };
}
