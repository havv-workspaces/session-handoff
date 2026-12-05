import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { contextWindowFor, DEFAULTS, loadConfig } from '../scripts/lib/config.ts';
import { readLatestUsage } from '../scripts/lib/usage.ts';
import { loadState, pruneState, saveState } from '../scripts/lib/state.ts';
import { updateIndex } from '../scripts/lib/indexmd.ts';
import { gitignoreSuggestion, resolveHandoff } from '../scripts/lib/paths.ts';
import { runHook } from '../scripts/hook.ts';
import { assistant, isolatedEnv, readAllFiles, SENTINEL, tmp, transcript, userLine, write } from './helpers.ts';

// C1 usage
test('percent source: latest main-chain assistant, skips sidechain/corrupt/synthetic', () => {
  const d = tmp();
  const f = transcript(d, [
    assistant(1000),
    userLine(),
    assistant(50000),
    assistant(90000, { isSidechain: true }),
    assistant(70000, {}, '<synthetic>'),
    '{"type":"assistant","message":{"usage":{"input_tok', // cut line
  ]);
  const u = readLatestUsage(f)!;
  assert.equal(u.tokens, 50000); // 10 + (50000-30) + 20
  assert.equal(u.model, 'claude-test-1');
  assert.equal(u.timestamp, '2026-01-01T00:00:00Z');
  assert.equal(JSON.stringify(u).includes(SENTINEL), false);
});

test('usage: null when no usage; reads only the tail of a big file', () => {
  const d = tmp();
  assert.equal(readLatestUsage(transcript(d, [userLine()])), null);
  assert.equal(readLatestUsage(path.join(d, 'missing.jsonl')), null);
  const filler = Array.from({ length: 3000 }, userLine); // ~300KB of filler
  const big = transcript(d, [assistant(12345), ...filler, assistant(77777)], 'big.jsonl');
  const u = readLatestUsage(big, { initial: 4096 })!;
  assert.equal(u.tokens, 77777);
  assert.ok(u.bytesRead <= 4096, `read ${u.bytesRead}`);
  // only the old entry reachable after growing the window
  const old = transcript(d, [assistant(12345), ...filler], 'old.jsonl');
  assert.equal(readLatestUsage(old, { initial: 4096, max: 1024 * 1024 })!.tokens, 12345);
  assert.equal(readLatestUsage(old, { initial: 4096, max: 8192 }), null);
});

test('contextWindow table by model substring', () => {
  const c = { contextWindow: { default: 200000, opus: 1000000, 'opus-mini': 500000 } };
  assert.equal(contextWindowFor(c, 'claude-opus-5'), 1000000);
  assert.equal(contextWindowFor(c, 'claude-opus-mini-1'), 500000);
  assert.equal(contextWindowFor(c, 'claude-haiku'), 200000);
  assert.equal(contextWindowFor(c, undefined), 200000);
  assert.equal(contextWindowFor({ contextWindow: 123456 }, 'x'), 123456);
});

// C8 config
test('config precedence: project overrides user only for project-safe keys', () => {
  const root = tmp();
  const env = isolatedEnv(root);
  assert.deepEqual(loadConfig(path.join(root, 'proj'), env).config, DEFAULTS);
  write(path.join(root, 'home', 'session-handoff.json'), JSON.stringify({ mode: 'auto', remindAt: 60, maxChain: 5 }));
  write(path.join(root, 'proj', '.claude', 'session-handoff.json'), JSON.stringify({ remindAt: 50, handoffDir: 'docs/handoff', perSubmodule: true, archiveAfterDays: 7 }));
  const { config, warnings, sources } = loadConfig(path.join(root, 'proj'), env);
  assert.equal(config.mode, 'auto');
  assert.equal(config.remindAt, 60); // behaviour keys are user-config only
  assert.equal(config.archiveAfterDays, 7);
  assert.equal(config.maxChain, 5);
  assert.equal(config.handoffDir, 'docs/handoff');
  assert.equal(config.perSubmodule, true);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /"remindAt" is only honoured in the user config/);
  assert.equal(sources.length, 2);
});

test('broken config -> defaults + warnings, no crash', () => {
  const root = tmp();
  const env = isolatedEnv(root);
  write(path.join(root, 'proj', '.claude', 'session-handoff.json'), '{ not json');
  let r = loadConfig(path.join(root, 'proj'), env);
  assert.deepEqual(r.config, DEFAULTS);
  assert.match(r.warnings.join(), /invalid JSON/);
  write(
    path.join(root, 'proj', '.claude', 'session-handoff.json'),
    JSON.stringify({ mode: 'bogus', remindAt: 150, maxChain: 0, continue: 'yes', handoffDir: '../evil', contextWindow: 5, language: 'xx', extra: 1 }),
  );
  r = loadConfig(path.join(root, 'proj'), env);
  assert.deepEqual(r.config, DEFAULTS);
  assert.equal(r.warnings.length, 8);
  write(path.join(root, 'proj', '.claude', 'session-handoff.json'), '{}');
  write(path.join(root, 'home', 'session-handoff.json'), JSON.stringify({ remindAt: 90, autoAt: 80 }));
  r = loadConfig(path.join(root, 'proj'), env);
  assert.equal(r.config.remindAt, 70);
  assert.match(r.warnings.join(), /must be lower/);
  write(path.join(root, 'proj', '.claude', 'session-handoff.json'), '[1]');
  assert.match(loadConfig(path.join(root, 'proj'), env).warnings.join(), /JSON object/);
});

// C3 state
test('state: roundtrip, prune old, unsafe ids dropped', () => {
  const f = path.join(tmp(), 'state.json');
  const st = loadState(f);
  st.sessions['a'] = { ts: Date.now(), fired: { remind: 1 } };
  st.sessions['old'] = { ts: Date.now() - 30 * 24 * 3600 * 1000, fired: {} };
  saveState(f, st);
  const again = loadState(f);
  assert.ok(again.sessions['a']);
  assert.equal(again.sessions['old'], undefined);
  fs.writeFileSync(f, JSON.stringify({ sessions: { '../x': { ts: Date.now(), fired: {} }, __proto__x: { ts: Date.now(), fired: {} } } }));
  assert.deepEqual(Object.keys(loadState(f).sessions), ['__proto__x']);
  const big = loadState(path.join(tmp(), 'n.json'));
  for (let i = 0; i < 260; i++) big.sessions[`s${i}`] = { ts: Date.now() - i, fired: {} };
  pruneState(big);
  assert.equal(Object.keys(big.sessions).length, 200);
});

// C6 paths
function repoTree() {
  const root = tmp();
  fs.mkdirSync(path.join(root, '.git'));
  fs.mkdirSync(path.join(root, 'node', 'apps', 'sub', 'src'), { recursive: true });
  write(path.join(root, 'node', 'apps', 'sub', '.git'), 'gitdir: ../../../.git/modules/sub\n');
  write(path.join(root, '.gitmodules'), '[submodule "sub"]\n\tpath = node/apps/sub\n\turl = x\n');
  fs.mkdirSync(path.join(root, 'plain', 'inner'), { recursive: true });
  fs.mkdirSync(path.join(root, 'plain', '.git'));
  return root;
}

test('resolve: project default, docs/handoff, perSubmodule, shared at root, outside git', () => {
  const root = repoTree();
  const sub = path.join(root, 'node', 'apps', 'sub');
  let r = resolveHandoff(path.join(root, 'node'), { handoffDir: '.claude/handoff', perSubmodule: false });
  assert.equal(r.dir, path.join(root, '.claude', 'handoff'));
  assert.equal(r.isSubmodule, false);
  r = resolveHandoff(path.join(sub, 'src'), { handoffDir: 'docs/handoff', perSubmodule: false });
  assert.equal(r.dir, path.join(root, 'docs', 'handoff')); // not per-submodule: everything at root
  r = resolveHandoff(path.join(sub, 'src'), { handoffDir: 'docs/handoff', perSubmodule: true });
  assert.equal(r.dir, path.join(sub, 'docs', 'handoff'));
  assert.equal(r.sharedFile, path.join(root, 'docs', 'handoff', '_shared.md'));
  assert.equal(r.indexFile, path.join(sub, 'docs', 'handoff', 'INDEX.md'));
  assert.equal(r.submodulePath, 'node/apps/sub');
  assert.equal(r.rootRepo, root);
  r = resolveHandoff(root, { handoffDir: 'docs/handoff', perSubmodule: true });
  assert.equal(r.dir, path.join(root, 'docs', 'handoff'));
  assert.equal(r.sharedFile, path.join(r.dir, '_shared.md'));
  // nested repo NOT listed in .gitmodules is its own root
  r = resolveHandoff(path.join(root, 'plain', 'inner'), { handoffDir: 'h', perSubmodule: true });
  assert.equal(r.isSubmodule, false);
  assert.equal(r.dir, path.join(root, 'plain', 'h'));
  const nogit = tmp();
  r = resolveHandoff(nogit, { handoffDir: '.claude/handoff', perSubmodule: true });
  assert.equal(r.dir, path.join(nogit, '.claude', 'handoff'));
});

test('gitignore suggestion only for .claude/ dirs not yet ignored', () => {
  const root = tmp();
  const r = { baseRoot: root, global: false };
  assert.equal(gitignoreSuggestion(r, { handoffDir: 'docs/handoff' }), null);
  assert.equal(gitignoreSuggestion(r, { handoffDir: '.claude/handoff' }), '.claude/handoff/');
  write(path.join(root, '.gitignore'), 'node_modules\n/.claude/handoff/\n');
  assert.equal(gitignoreSuggestion(r, { handoffDir: '.claude/handoff' }), null);
  write(path.join(root, '.gitignore'), '.claude/\n');
  assert.equal(gitignoreSuggestion(r, { handoffDir: '.claude/handoff' }), null);
});

// C9 INDEX.md
test('INDEX.md create, add, update in place, escape', () => {
  const dir = path.join(tmp(), 'h');
  const t = new Date('2026-02-03T04:05:00Z');
  updateIndex(dir, { slug: 'a', title: 'First | task', status: 'in-progress', time: t });
  updateIndex(dir, { slug: 'b', title: 'Second\nline', status: 'done', time: t });
  updateIndex(dir, { slug: 'a', title: 'First renamed', status: 'done', time: t });
  const text = fs.readFileSync(path.join(dir, 'INDEX.md'), 'utf8');
  const rows = text.split('\n').filter((l) => l.includes('.md)'));
  assert.equal(rows.length, 2);
  assert.match(rows[0], /First renamed.*done.*\[a\.md\]\(a\.md\)/);
  assert.match(rows[1], /Second line/);
  assert.match(rows[0], /2026-02-03 04:05Z/);
  updateIndex(dir, { slug: 'b', title: 'Pipe \\| a|b', status: 'x', time: t });
  assert.equal(fs.readFileSync(path.join(dir, 'INDEX.md'), 'utf8').split('\n').filter((l) => l.includes('.md)')).length, 2);
  assert.throws(() => updateIndex(dir, { slug: '../x', title: 't', status: 's' }));
});

// C2 hook never prints content; transcript untouched
test('hook output and state never contain conversation text', () => {
  const root = tmp();
  const env = isolatedEnv(root);
  const t = transcript(root, [userLine(), assistant(190000)]);
  const before = fs.readFileSync(t, 'utf8');
  write(path.join(root, 'home', 'session-handoff.json'), JSON.stringify({ mode: 'auto', autoAt: 80, contextWindow: 200000 }));
  const input = JSON.stringify({ session_id: 's1', transcript_path: t, cwd: path.join(root, 'proj'), hook_event_name: 'Stop' });
  const r = runHook(input, { ...env, CLAUDE_PROJECT_DIR: path.join(root, 'proj') });
  assert.ok(r.stdout.length > 0);
  assert.equal(r.stdout.includes(SENTINEL), false);
  assert.equal(readAllFiles(path.join(root, 'state')).includes(SENTINEL), false);
  assert.equal(fs.readFileSync(t, 'utf8'), before);
  // garbage input and missing transcript do not crash
  assert.equal(runHook('not json', env).stdout, '');
  assert.equal(runHook(JSON.stringify({ session_id: 's2', transcript_path: path.join(root, 'nope') }), env).stdout, '');
});
