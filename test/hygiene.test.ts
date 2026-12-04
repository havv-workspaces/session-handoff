import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { buildResumePrompt } from '../scripts/lib/chain.ts';
import { activeAnchors, formatDecision, fullySuperseded, parseDecisionLine, parseDecisions } from '../scripts/lib/decisions.ts';
import type { Decision } from '../scripts/lib/decisions.ts';
import { estTokens } from '../scripts/lib/hygiene.ts';
import { cleanTags, parseIndex, patchIndex, readIndex, updateIndex } from '../scripts/lib/indexmd.ts';
import { run } from '../scripts/handoff.ts';
import { isolatedEnv, tmp, write } from './helpers.ts';

const SHA = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0';

// C22 decisions format
test('decision line: format and parse roundtrip; superseded kept short', () => {
  const d: Decision = { id: 'D2', status: 'active', date: '2026-12-04', text: 'Use ajv | for schema', why: 'cross-check', supersedes: ['D1', 'other-job#D3'], supersededBy: [], anchors: ['schema/a.json', 'scripts/lib/config.ts'], head: SHA, affects: [] };
  const line = formatDecision(d);
  assert.equal(line, `- D2 [active] 2026-12-04 | Use ajv / for schema | why: cross-check | supersedes: D1, other-job#D3 | anchors: schema/a.json, scripts/lib/config.ts | head: ${SHA}`);
  const back = parseDecisionLine(line)!;
  assert.equal(back.id, 'D2');
  assert.equal(back.status, 'active');
  assert.deepEqual(back.anchors, d.anchors);
  assert.deepEqual(back.supersedes, ['D1', 'other-job#D3']);
  assert.equal(back.head, SHA);
  const old: Decision = { ...d, id: 'D1', status: 'superseded', supersedes: [], supersededBy: ['D2'] };
  const short = formatDecision(old);
  assert.equal(short.includes('anchors'), false);
  assert.equal(short.includes('head:'), false);
  assert.match(short, /superseded-by: D2/);
  assert.equal(parseDecisionLine(short)!.status, 'superseded');
});

test('decision parsing: unknown keys ignored, unsafe anchors and bad head dropped, shared entries, old files unstructured', () => {
  const d = parseDecisionLine('- S1 [active] 2026-12-04 | Contract X | why: y | affects: node/a, python/b | anchors: ok/file.ts, ../etc/passwd, /abs, -rf, a\\..\\b | head: nothex | future: 1')!;
  assert.deepEqual(d.anchors, ['ok/file.ts']);
  assert.equal(d.head, undefined);
  assert.deepEqual(d.affects, ['node/a', 'python/b']);
  const text = ['# Job', '## Decisions', '- D1 [active] 2026-12-01 | A | why: b', '- D2 [rejected] 2026-12-01 | C', 'free text', '- not a decision'].join('\n');
  const p = parseDecisions(text);
  assert.equal(p.structured, true);
  assert.equal(p.decisions.length, 2);
  assert.equal(fullySuperseded(p), false);
  assert.equal(fullySuperseded(parseDecisions('- D1 [superseded] 2026-12-01 | A\n- D2 [rejected] 2026-12-01 | B')), true);
  const legacy = parseDecisions('# Old handoff\n\n## Decisions\n- We chose X because Y\n- Rejected Z');
  assert.equal(legacy.structured, false);
  assert.equal(fullySuperseded(legacy), false);
  assert.deepEqual(activeAnchors(p.decisions), []);
});

// C23 INDEX migration
test('INDEX: old 4-column rows are read and migrated without losing data', () => {
  const dir = tmp();
  write(path.join(dir, 'INDEX.md'), '# Handoff index\n\n| Updated | Title | Status | File |\n|---|---|---|---|\n| 2026-02-03 04:05Z | Old \\| title | done | [old.md](old.md) |\n| 2026-02-02 01:00Z | Other | in-progress | [other.md](other.md) |\n');
  const rows = parseIndex(fs.readFileSync(path.join(dir, 'INDEX.md'), 'utf8'));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].title, 'Old | title');
  assert.deepEqual(rows[0].tags, []);
  assert.equal(rows[0].anchors, 0);
  updateIndex(dir, { slug: 'new', title: 'New', status: 'in-progress', tags: ['Auth', 'api', 'bad tag!'], area: 'node/apps x', anchors: 3 });
  const text = fs.readFileSync(path.join(dir, 'INDEX.md'), 'utf8');
  assert.match(text, /\| Updated \| Title \| Status \| Tags \| Area \| Anchors \| File \|/);
  const after = readIndex(dir);
  assert.deepEqual(after.map((r) => r.slug), ['new', 'old', 'other']);
  assert.deepEqual(after[0].tags, ['auth', 'api']);
  assert.equal(after[0].area, 'node/apps-x');
  assert.equal(after[0].anchors, 3);
  assert.equal(after[1].title, 'Old | title');
  assert.equal(after[1].status, 'done');
  // fields left out keep their previous value
  updateIndex(dir, { slug: 'new', title: 'New 2', status: 'blocked' });
  const kept = readIndex(dir).find((r) => r.slug === 'new')!;
  assert.deepEqual(kept.tags, ['auth', 'api']);
  assert.equal(kept.anchors, 3);
  assert.equal(readIndex(dir).length, 3);
  patchIndex(dir, [{ slug: 'old', status: 'archived', file: 'archive/old.md' }]);
  const arch = readIndex(dir).find((r) => r.slug === 'old')!;
  assert.equal(arch.status, 'archived');
  assert.equal(arch.file, 'archive/old.md');
  assert.deepEqual(cleanTags(['a', 'a', 'B']), ['a', 'b']);
});

function repo(config: Record<string, unknown> = {}) {
  const root = tmp();
  const env = { ...isolatedEnv(root), CLAUDE_PROJECT_DIR: path.join(root, 'proj') };
  const cwd = path.join(root, 'proj');
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  write(path.join(cwd, '.claude', 'session-handoff.json'), JSON.stringify({ handoffDir: 'docs/handoff', ...config }));
  return { root, env, cwd, dir: path.join(cwd, 'docs', 'handoff') };
}

test('CLI index: tags/area/status flags, status validation, anchors counted from the handoff', () => {
  const { env, cwd, dir } = repo();
  write(path.join(dir, 'job.md'), `# Job\n${['- D1 [active] 2026-12-04 | A | anchors: a.ts, b.ts | head: ' + SHA, '- D2 [active] 2026-12-04 | B | anchors: b.ts', '- D3 [superseded] 2026-12-04 | C'].join('\n')}\n`);
  run('index', { slug: 'job', title: 'Job', tags: 'auth,api', area: 'node/apps/x', status: 'blocked' }, { env, cwd });
  const row = readIndex(dir)[0];
  assert.deepEqual(row.tags, ['auth', 'api']);
  assert.equal(row.area, 'node/apps/x');
  assert.equal(row.status, 'blocked');
  assert.equal(row.anchors, 2);
  for (const st of ['superseded', 'archived', 'done', 'in-progress']) run('index', { slug: 'job', title: 'Job', status: st }, { env, cwd });
  assert.throws(() => run('index', { slug: 'job', title: 'Job', status: 'weird' }, { env, cwd }), /invalid --status/);
  assert.throws(() => run('index', { slug: '../x', title: 'T' }, { env, cwd }), /invalid slug/);
});

test('CLI resolve reports git HEAD (mock) so the skill can write anchors', () => {
  const { env, cwd } = repo();
  const r = run('resolve', {}, { env, cwd, git: () => ({ ok: true, stdout: `${SHA}\n` }) }) as { head: string };
  assert.equal(r.head, SHA);
  assert.equal((run('resolve', {}, { env, cwd, git: () => ({ ok: false, stdout: '' }) }) as { head: unknown }).head, null);
});

// C24 budget and related
test('budget: estimated tokens = chars / 3.2, warnings above maxHandoffTokens, shared included', () => {
  assert.equal(estTokens(320), 100);
  assert.equal(estTokens(321), 101);
  const { env, cwd, dir } = repo({ maxHandoffTokens: 500 });
  write(path.join(dir, 'small.md'), 'x'.repeat(320));
  write(path.join(dir, 'big.md'), 'y'.repeat(3200)); // 1000 tokens
  write(path.join(dir, '_shared.md'), 'z'.repeat(640));
  const b = run('budget', {}, { env, cwd }) as { handoffs: { file: string; tokens: number; over: boolean }[]; shared: { tokens: number }; warnings: string[]; advice: string; totalTokens: number; note: string };
  assert.equal(b.handoffs.find((h) => h.file.endsWith('small.md'))!.tokens, 100);
  assert.equal(b.handoffs.find((h) => h.file.endsWith('big.md'))!.over, true);
  assert.equal(b.shared.tokens, 200);
  assert.equal(b.totalTokens, 1300);
  assert.equal(b.warnings.length, 1);
  assert.match(b.warnings[0], /big\.md.*1000 tokens \(estimate\)/);
  assert.match(b.advice, /prune/);
  assert.match(b.note, /estimated/);
  const st = run('status', {}, { env, cwd }) as { budget: { warnings: string[] } };
  assert.equal(st.budget.warnings.length, 1);
});

test('related: only handoffs sharing tags, area or anchor files; archived ignored', () => {
  const { env, cwd, dir } = repo();
  write(path.join(dir, 'auth.md'), '- D1 [active] 2026-12-04 | A | anchors: src/auth.ts | head: ' + SHA + '\n');
  write(path.join(dir, 'ui.md'), '- D1 [active] 2026-12-04 | B | anchors: src/ui.ts | head: ' + SHA + '\n');
  write(path.join(dir, 'gone.md'), 'x');
  updateIndex(dir, { slug: 'auth', title: 'Auth', status: 'in-progress', tags: ['auth'], area: 'node/api' });
  updateIndex(dir, { slug: 'ui', title: 'UI', status: 'in-progress', tags: ['ui'], area: 'node/web' });
  updateIndex(dir, { slug: 'gone', title: 'Gone', status: 'archived', tags: ['auth'] });
  const slugs = (a: Record<string, string>) => (run('related', a, { env, cwd }) as { related: { slug: string }[] }).related.map((x) => x.slug);
  assert.deepEqual(slugs({ tags: 'auth' }), ['auth']);
  assert.deepEqual(slugs({ area: 'node/web' }), ['ui']);
  assert.deepEqual(slugs({ files: 'src/ui.ts,src/zzz.ts' }), ['ui']);
  assert.deepEqual(slugs({ tags: 'nothing' }), []);
  assert.deepEqual(slugs({}).sort(), ['auth', 'ui']);
});

// C25 stale
function gitRepo() {
  const root = tmp();
  const cwd = path.join(root, 'proj');
  fs.mkdirSync(cwd, { recursive: true });
  const git = (...a: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q');
  for (const f of ['a.ts', 'b.ts', 'c.ts']) write(path.join(cwd, 'src', f), `export const x = '${f}';\n`);
  write(path.join(cwd, '.claude', 'session-handoff.json'), JSON.stringify({ handoffDir: 'docs/handoff' }));
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  const head = git('rev-parse', 'HEAD');
  return { root, cwd, git, head, env: { ...isolatedEnv(root), CLAUDE_PROJECT_DIR: cwd }, dir: path.join(cwd, 'docs', 'handoff') };
}

test('stale: modified and deleted anchors flagged, unchanged ok, policy decision has no anchor, superseded skipped', () => {
  const g = gitRepo();
  write(
    path.join(g.dir, 'job.md'),
    [
      `- D1 [active] 2026-12-04 | Uses a | anchors: src/a.ts | head: ${g.head}`,
      `- D2 [active] 2026-12-04 | Uses b | anchors: src/b.ts | head: ${g.head}`,
      `- D3 [active] 2026-12-04 | Uses c | anchors: src/c.ts | head: ${g.head}`,
      '- D4 [active] 2026-12-04 | Always write tests first',
      `- D5 [superseded] 2026-12-04 | Old | superseded-by: D1`,
      '',
    ].join('\n'),
  );
  write(path.join(g.dir, 'legacy.md'), '# Legacy\n- we decided something\n');
  write(path.join(g.cwd, 'src', 'a.ts'), 'changed\n');
  fs.rmSync(path.join(g.cwd, 'src', 'b.ts'));
  g.git('add', '-A');
  g.git('commit', '-q', '-m', 'change a, delete b');
  const out = run('stale', { file: 'job' }, { env: g.env, cwd: g.cwd }) as { items: { id: string; status: string; reason: string; changed?: { change: string; path: string }[] }[]; summary: Record<string, number>; note: string };
  const by = Object.fromEntries(out.items.map((i) => [i.id, i]));
  assert.equal(by.D1.status, 'maybe-stale');
  assert.deepEqual(by.D1.changed, [{ change: 'M', path: 'src/a.ts' }]);
  assert.equal(by.D2.status, 'maybe-stale');
  assert.deepEqual(by.D2.changed, [{ change: 'D', path: 'src/b.ts' }]);
  assert.match(by.D1.reason, /possibly stale/);
  assert.equal(by.D3.status, 'ok');
  assert.equal(by.D4.status, 'unverifiable');
  assert.match(by.D4.reason, /no anchor/);
  assert.equal(by.D5, undefined);
  assert.deepEqual(out.summary, { ok: 1, maybeStale: 2, unverifiable: 1 });
  assert.match(out.note, /hint, not proof/);
  // without --file: all open handoffs; the legacy one is reported as unstructured, never checked
  const all = run('stale', {}, { env: g.env, cwd: g.cwd }) as { unstructured: string[]; items: unknown[] };
  assert.equal(all.unstructured.length, 1);
  assert.match(all.unstructured[0], /legacy\.md$/);
  assert.equal(all.items.length, 4);
  // never reads outside the handoff dir
  assert.throws(() => run('stale', { file: path.join(g.cwd, 'src', 'a.ts') }, { env: g.env, cwd: g.cwd }), /only reads files inside/);
});

test('stale: no git -> unverifiable; unknown head -> unverifiable', () => {
  const root = tmp();
  const cwd = path.join(root, 'plain');
  fs.mkdirSync(cwd, { recursive: true });
  write(path.join(cwd, '.claude', 'session-handoff.json'), JSON.stringify({ handoffDir: 'docs/handoff' }));
  write(path.join(cwd, 'docs', 'handoff', 'job.md'), `- D1 [active] 2026-12-04 | X | anchors: a.ts | head: ${SHA}\n`);
  const env = { ...isolatedEnv(root), CLAUDE_PROJECT_DIR: cwd };
  const out = run('stale', { file: 'job' }, { env, cwd }) as { items: { status: string; reason: string }[] };
  assert.equal(out.items[0].status, 'unverifiable');
  assert.match(out.items[0].reason, /cannot check/);
  const g = gitRepo();
  write(path.join(g.dir, 'job.md'), `- D1 [active] 2026-12-04 | X | anchors: src/a.ts | head: ${SHA}\n`);
  assert.equal((run('stale', { file: 'job' }, { env: g.env, cwd: g.cwd }) as { items: { status: string }[] }).items[0].status, 'unverifiable');
});

test('stale: GitNexus hint only when enabled and detected, best effort, fixed argv', () => {
  const g = gitRepo();
  write(path.join(g.dir, 'job.md'), `- D1 [active] 2026-12-04 | A | anchors: src/a.ts | head: ${g.head}\n`);
  write(path.join(g.cwd, 'src', 'a.ts'), 'changed\n');
  g.git('commit', '-q', '-am', 'change');
  fs.mkdirSync(path.join(g.cwd, '.gitnexus')); // user uses GitNexus
  const calls: { args: string[]; opts: { shell: boolean } }[] = [];
  const spawn = ((_c: string, a: string[], o: { shell: boolean }) => (calls.push({ args: a, opts: o }), { status: 0, stdout: '3 symbols affected\n' })) as never;
  const stale = (deps: object) => run('stale', { file: 'job' }, { env: g.env, cwd: g.cwd, ...deps }) as { items: { hint?: string; status?: string }[] };
  // off by default: no call
  assert.equal(stale({ gitnexusSpawn: spawn }).items[0].hint, undefined);
  assert.equal(calls.length, 0);
  write(path.join(g.cwd, '.claude', 'session-handoff.json'), JSON.stringify({ handoffDir: 'docs/handoff', gitnexusIndex: 'auto' }));
  const hinted = stale({ gitnexusSpawn: spawn });
  assert.match(hinted.items[0].hint!, /hint only.*3 symbols affected/);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args.slice(-5), ['detect-changes', '--scope', 'compare', '--base-ref', g.head]);
  assert.equal(calls[0].opts.shell, false);
  // failure is silent
  const failing = stale({ gitnexusSpawn: (() => ({ status: 1, stdout: '' })) as never });
  assert.equal(failing.items[0].hint, undefined);
  assert.equal(failing.items[0].status, 'maybe-stale');
  const throwing = stale({ gitnexusSpawn: (() => { throw new Error('boom'); }) as never });
  assert.equal(throwing.items[0].hint, undefined);
});

// C26 prune
const DAYS = 24 * 3600 * 1000;

function pruneFixture() {
  const f = repo({ archiveAfterDays: 30, maxHandoffTokens: 500 });
  const now = Date.now();
  const old = new Date(now - 40 * DAYS);
  const aged = (file: string, daysAgo: number) => fs.utimesSync(file, new Date(now - daysAgo * DAYS), new Date(now - daysAgo * DAYS));
  write(path.join(f.dir, 'olddone.md'), '# old done');
  write(path.join(f.dir, 'olddone.resume.md'), 'resume');
  write(path.join(f.dir, 'olddone.continue.cmd'), 'launcher');
  write(path.join(f.dir, 'freshdone.md'), '# fresh done');
  write(path.join(f.dir, 'replaced.md'), '- D1 [superseded] 2026-12-01 | A | superseded-by: D2\n- D2 [rejected] 2026-12-01 | B\n');
  write(path.join(f.dir, 'active.md'), '- D1 [active] 2026-12-01 | A\n' + 'y'.repeat(3200));
  write(path.join(f.dir, 'session-abc-20260101T000000Z.snapshot.md'), 'snap old');
  write(path.join(f.dir, 'session-abc-20261201T000000Z.snapshot.md'), 'snap fresh');
  write(path.join(f.dir, 'active.next.log'), 'old log');
  aged(path.join(f.dir, 'session-abc-20260101T000000Z.snapshot.md'), 60);
  aged(path.join(f.dir, 'active.next.log'), 45);
  updateIndex(f.dir, { slug: 'olddone', title: 'Old', status: 'done', time: old });
  updateIndex(f.dir, { slug: 'freshdone', title: 'Fresh', status: 'done', time: new Date(now - 2 * DAYS) });
  updateIndex(f.dir, { slug: 'replaced', title: 'Replaced', status: 'in-progress' });
  updateIndex(f.dir, { slug: 'active', title: 'Active', status: 'in-progress' });
  write(path.join(f.cwd, 'outside.md'), 'must not move'); // a sibling outside the handoff dir
  return { ...f, now };
}

const tree = (d: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const walk = (p: string) => {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const f = path.join(p, e.name);
      if (e.isDirectory()) walk(f);
      else out[e.name] = fs.readFileSync(f, 'utf8');
    }
  };
  walk(d);
  return out;
};

test('prune dry run lists candidates and moves nothing', () => {
  const f = pruneFixture();
  const before = JSON.stringify(fs.readdirSync(f.dir).sort());
  const idxBefore = fs.readFileSync(path.join(f.dir, 'INDEX.md'), 'utf8');
  const out = run('prune', {}, { env: f.env, cwd: f.cwd, now: f.now }) as { dryRun: boolean; candidates: { file: string; kind: string; action: string }[]; moved: unknown[] };
  assert.equal(out.dryRun, true);
  assert.equal(out.moved.length, 0);
  const kinds = Object.fromEntries(out.candidates.map((c) => [path.basename(c.file), `${c.kind}/${c.action}`]));
  assert.equal(kinds['olddone.md'], 'done-old/archive');
  assert.equal(kinds['replaced.md'], 'superseded/archive');
  assert.equal(kinds['olddone.resume.md'], 'sidecar-of-archived/archive');
  assert.equal(kinds['olddone.continue.cmd'], 'sidecar-of-archived/archive');
  assert.equal(kinds['session-abc-20260101T000000Z.snapshot.md'], 'old-artifact/archive');
  assert.equal(kinds['active.next.log'], 'old-artifact/archive');
  assert.equal(kinds['active.md'], 'over-budget/compact');
  assert.equal(kinds['freshdone.md'], undefined);
  assert.equal(kinds['session-abc-20261201T000000Z.snapshot.md'], undefined);
  assert.equal(JSON.stringify(fs.readdirSync(f.dir).sort()), before);
  assert.equal(fs.readFileSync(path.join(f.dir, 'INDEX.md'), 'utf8'), idxBefore);
  assert.equal(fs.existsSync(path.join(f.dir, 'archive')), false);
});

test('prune --confirm moves to archive/, updates INDEX, never deletes, never touches outside', () => {
  const f = pruneFixture();
  const before = { ...tree(f.cwd) };
  const out = run('prune', { confirm: 'true' }, { env: f.env, cwd: f.cwd, now: f.now }) as { dryRun: boolean; moved: { from: string; to: string }[] };
  assert.equal(out.dryRun, false);
  assert.ok(out.moved.length >= 6);
  for (const m of out.moved) {
    assert.equal(path.dirname(m.from), path.resolve(f.dir));
    assert.equal(path.dirname(m.to), path.join(f.dir, 'archive'));
  }
  const after = tree(f.cwd);
  for (const [name, content] of Object.entries(before)) if (name !== 'INDEX.md') assert.equal(after[name], content, `${name} content preserved`);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'outside.md'), 'utf8'), 'must not move');
  assert.ok(fs.existsSync(path.join(f.dir, 'archive', 'olddone.md')));
  assert.ok(fs.existsSync(path.join(f.dir, 'archive', 'olddone.resume.md')));
  assert.equal(fs.existsSync(path.join(f.dir, 'olddone.md')), false);
  assert.ok(fs.existsSync(path.join(f.dir, 'active.md')));
  assert.ok(fs.existsSync(path.join(f.dir, 'freshdone.md')));
  const rows = Object.fromEntries(readIndex(f.dir).map((r) => [r.slug, r]));
  assert.equal(rows.olddone.status, 'archived');
  assert.equal(rows.olddone.file, 'archive/olddone.md');
  assert.equal(rows.replaced.status, 'archived');
  assert.equal(rows.active.status, 'in-progress');
  assert.equal(rows.freshdone.status, 'done');
  // archived handoffs are not offered again and not read by `related`/`stale`
  assert.deepEqual((run('related', {}, { env: f.env, cwd: f.cwd }) as { related: { slug: string }[] }).related.map((r) => r.slug).sort(), ['active', 'freshdone']);
  // second run is a no-op for moved files; a name collision never overwrites
  write(path.join(f.dir, 'olddone.md'), 'new file with the same name');
  updateIndex(f.dir, { slug: 'olddone', title: 'Again', status: 'done', time: new Date(f.now - 40 * DAYS) });
  const again = run('prune', { confirm: 'true' }, { env: f.env, cwd: f.cwd, now: f.now }) as { moved: { to: string }[] };
  assert.ok(again.moved.some((m) => m.to.endsWith('olddone.md') && path.basename(m.to) !== 'olddone.md'));
  assert.equal(fs.readFileSync(path.join(f.dir, 'archive', 'olddone.md'), 'utf8'), '# old done');
});

test('no command deletes files: sources contain no delete calls for handoff data and prune keeps the file count', () => {
  const root = path.resolve(import.meta.dirname, '..', 'scripts');
  for (const rel of ['lib/hygiene.ts', 'handoff.ts', 'lib/decisions.ts', 'lib/indexmd.ts']) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.equal(/unlinkSync|rmSync|rmdirSync|\.unlink\(|fs\.rm\(|truncateSync/.test(text), false, rel);
  }
  const f = pruneFixture();
  const count = () => Object.keys(tree(f.dir)).length;
  const n = count();
  run('prune', { confirm: 'true' }, { env: f.env, cwd: f.cwd, now: f.now });
  assert.equal(count(), n); // INDEX.md plus every moved file still exist
});

// C27 resume prompt
test('resume prompt: run stale first, rely on [active] only, ignore superseded and archive/', () => {
  const p = buildResumePrompt('/h/job.md', '/h/_shared.md', '/plugin/dist/handoff.js');
  assert.match(p, /Continue the previous session/);
  assert.match(p, /node "\/plugin\/dist\/handoff\.js" stale --file "\/h\/job\.md"/);
  assert.match(p, /needs re-verification before relying on it/);
  assert.match(p, /only on decisions marked \[active\]/);
  assert.match(p, /do not read the archive\/ folder/);
  assert.equal(buildResumePrompt('/a.md', '/_shared.md').includes('stale --file'), false);
});

test('finish writes a resume file that tells the new session to run stale', () => {
  const { env, cwd, dir } = repo({ continue: false });
  write(path.join(dir, 'job.md'), '# job');
  const out = run('finish', { file: path.join(dir, 'job.md') }, { env, cwd, fingerprint: () => 'f' }) as { resumeFile: string };
  const text = fs.readFileSync(out.resumeFile, 'utf8');
  assert.match(text, /handoff\.js" stale --file/);
});
