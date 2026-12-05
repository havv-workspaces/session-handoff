import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { runHook } from '../scripts/hook.ts';
import { run } from '../scripts/handoff.ts';
import { MAX_SNAPSHOTS, snapshotFiles } from '../scripts/lib/snapshot.ts';
import { assistant, isolatedEnv, readAllFiles, SENTINEL, tmp, userLine, write } from './helpers.ts';

const T0 = Math.floor(Date.now() / 1000) * 1000; // real clock: state pruning compares against Date.now()
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

function setup(config: Record<string, unknown> = {}) {
  const root = tmp();
  const env = { ...isolatedEnv(root), CLAUDE_PROJECT_DIR: path.join(root, 'proj'), SECRET_ENV_VALUE: 'ENVSECRET_12345' };
  fs.mkdirSync(path.join(root, 'proj', '.git'), { recursive: true });
  write(path.join(root, 'home', 'session-handoff.json'), JSON.stringify({ contextWindow: 200000, ...config }));
  const transcript = path.join(root, 't.jsonl');
  write(transcript, '');
  const cwd = path.join(root, 'proj');
  const hook = (event: string, now: number, extra: Record<string, unknown> = {}, opts: Parameters<typeof runHook>[2] = {}) =>
    runHook(JSON.stringify({ session_id: 'sess-1', transcript_path: transcript, cwd, hook_event_name: event, ...extra }), env, { now, home: path.join(root, 'userhome'), ...opts }).stdout;
  const append = (lines: string[]) => fs.appendFileSync(transcript, lines.join('\n') + '\n');
  const filler = (n: number) => Array.from({ length: n }, userLine); // ~100 bytes each
  return { root, env, cwd, transcript, hook, append, filler, handoffDir: path.join(root, 'userhome', '.claude', 'session-handoff', 'proj') };
}

// C18 PostToolUse
test('PostToolUse throttle: skips while time or growth is insufficient, then reads', () => {
  const s = setup();
  s.append([assistant(80000)]); // 40%
  assert.equal(s.hook('PostToolUse', T0), ''); // first read, below threshold
  s.append([assistant(180000)]); // 90%, but tiny growth and 1s later
  assert.equal(s.hook('PostToolUse', T0 + 1000), '');
  assert.equal(s.hook('PostToolUse', T0 + 6000), ''); // enough time, not enough data
  s.append(s.filler(300).concat([assistant(150000)])); // > 20KB growth, last call 75%
  const out = JSON.parse(s.hook('PostToolUse', T0 + 12000));
  assert.equal(out.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(out.hookSpecificOutput.additionalContext, /75%/);
  assert.equal(out.decision, undefined);
});

test('PostToolUse fires once per threshold and shares memory with Stop/UserPromptSubmit', () => {
  const s = setup();
  s.append([assistant(150000)]);
  assert.ok(s.hook('PostToolUse', T0));
  s.append(s.filler(300).concat([assistant(160000)]));
  assert.equal(s.hook('PostToolUse', T0 + 10000), ''); // already fired
  assert.equal(s.hook('Stop', T0 + 11000), '');
  assert.equal(s.hook('UserPromptSubmit', T0 + 12000), '');
  // and the other way round: Stop fired first -> PostToolUse silent
  const s2 = setup();
  s2.append([assistant(150000)]);
  assert.ok(s2.hook('Stop', T0));
  assert.equal(s2.hook('PostToolUse', T0 + 10000), '');
});

test('PostToolUse auto: directive to finish the step then run handoff, no block; Stop then silent', () => {
  const s = setup({ mode: 'auto' });
  s.append([assistant(180000)]); // 90% >= autoAt
  const out = JSON.parse(s.hook('PostToolUse', T0));
  assert.match(out.hookSpecificOutput.additionalContext, /finish your current step, then run the `handoff` skill NOW/);
  assert.equal(out.decision, undefined);
  assert.equal(s.hook('Stop', T0 + 1000), '');
  // remind mode at 90% only reminds
  const r = setup();
  r.append([assistant(180000)]);
  assert.match(JSON.parse(r.hook('PostToolUse', T0)).hookSpecificOutput.additionalContext, /Suggested: \//);
});

test('mode off: no hook does anything, no snapshot, no state', () => {
  const s = setup({ mode: 'off' });
  s.append([assistant(190000)]);
  for (const e of ['PostToolUse', 'Stop', 'UserPromptSubmit', 'PreCompact', 'SessionEnd']) assert.equal(s.hook(e, T0), '', e);
  assert.equal(fs.existsSync(s.handoffDir), false);
  assert.equal(fs.existsSync(path.join(s.root, 'state')), false);
});

// C19 safety net
test('PreCompact: snapshot of facts only (no SENTINEL, no env values), user warned, compact not blocked', () => {
  const s = setup();
  s.append([userLine(), assistant(150000)]);
  const names = Array.from({ length: 60 }, (_, i) => `src/file${i}.ts`);
  const git = () => ({ branch: 'dev', head: 'abc123', changed: names });
  const out = JSON.parse(s.hook('PreCompact', T0, { trigger: 'auto', custom_instructions: SENTINEL }, { git }));
  assert.match(out.systemMessage, /\/session-handoff:handoff/);
  assert.equal(out.decision, undefined);
  const [file] = snapshotFiles(s.handoffDir);
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /event: PreCompact \(auto\)/);
  assert.match(text, /session: sess-1/);
  assert.match(text, /git branch: dev/);
  assert.match(text, /git HEAD: abc123/);
  assert.match(text, /context: 75%/);
  assert.match(text, /changed files \(60, first 50 shown\)/);
  assert.equal(text.includes('src/file49.ts'), true);
  assert.equal(text.includes('src/file50.ts'), false);
  assert.equal(readAllFiles(s.root).includes('ENVSECRET_12345'), false);
  assert.equal(text.includes(SENTINEL), false);
  assert.equal(readAllFiles(path.join(s.root, 'userhome')).includes(SENTINEL), false);
});

test('recent handoff suppresses the snapshot; an old one does not', () => {
  const s = setup();
  s.append([assistant(150000)]);
  const h = write(path.join(s.handoffDir, 'job.md'), '# job');
  fs.utimesSync(h, new Date(T0 - 5 * 60000), new Date(T0 - 5 * 60000));
  assert.equal(s.hook('PreCompact', T0), '');
  assert.equal(snapshotFiles(s.handoffDir).length, 0);
  fs.utimesSync(h, new Date(T0 - 3600000), new Date(T0 - 3600000));
  assert.ok(s.hook('PreCompact', T0));
  assert.equal(snapshotFiles(s.handoffDir).length, 1);
});

test('SessionEnd writes only when dirty or above remindAt, and prints nothing', () => {
  const clean = () => ({ branch: 'dev', head: 'h', changed: [] });
  const dirty = () => ({ branch: 'dev', head: 'h', changed: ['a.ts'] });
  let s = setup();
  s.append([assistant(40000)]); // 20%
  assert.equal(s.hook('SessionEnd', T0, { reason: 'clear' }, { git: clean }), '');
  assert.equal(snapshotFiles(s.handoffDir).length, 0);
  assert.equal(s.hook('SessionEnd', T0, { reason: 'logout' }, { git: dirty }), '');
  assert.match(fs.readFileSync(snapshotFiles(s.handoffDir)[0], 'utf8'), /event: SessionEnd \(logout\)/);
  s = setup();
  s.append([assistant(150000)]); // 75% >= remindAt
  s.hook('SessionEnd', T0, { reason: 'other' }, { git: clean });
  assert.equal(snapshotFiles(s.handoffDir).length, 1);
  // odd reason strings are not copied
  s = setup();
  s.append([assistant(150000)]);
  s.hook('SessionEnd', T0, { reason: `${SENTINEL}\n- injected` }, { git: dirty });
  const t = fs.readFileSync(snapshotFiles(s.handoffDir)[0], 'utf8');
  assert.match(t, /SessionEnd \(unknown\)/);
});

test('snapshot retention keeps the newest 5', () => {
  const s = setup();
  s.append([assistant(150000)]);
  const git = () => ({ branch: 'dev', head: 'h', changed: ['a'] });
  for (let i = 0; i < 7; i++) s.hook('PreCompact', T0 + i * 60000, { trigger: 'manual' }, { git });
  const files = snapshotFiles(s.handoffDir);
  assert.equal(files.length, MAX_SNAPSHOTS);
  assert.equal(fs.readdirSync(s.handoffDir).some((f) => f.includes(stamp(T0))), false);
  assert.equal(fs.readdirSync(s.handoffDir).some((f) => f.includes(stamp(T0 + 6 * 60000))), true);
});

test('snapshot location: relative dir with perSubmodule, and no git still works', () => {
  const root = tmp();
  const proj = path.join(root, 'proj');
  const sub = path.join(proj, 'mods', 'sub');
  fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
  fs.mkdirSync(sub, { recursive: true });
  write(path.join(sub, '.git'), 'gitdir: x\n');
  write(path.join(proj, '.gitmodules'), '[submodule "sub"]\n\tpath = mods/sub\n');
  write(path.join(proj, '.claude', 'session-handoff.json'), JSON.stringify({ handoffDir: 'docs/handoff', perSubmodule: true }));
  const env = { ...isolatedEnv(root), CLAUDE_PROJECT_DIR: proj };
  const tr = write(path.join(root, 't.jsonl'), assistant(900000) + '\n'); // 90% of the 1M default
  runHook(JSON.stringify({ session_id: 's9', transcript_path: tr, cwd: sub, hook_event_name: 'PreCompact', trigger: 'manual' }), env, { now: T0, git: () => ({ branch: null, head: null, changed: null }) });
  const [f] = snapshotFiles(path.join(sub, 'docs', 'handoff'));
  assert.ok(f);
  const text = fs.readFileSync(f, 'utf8');
  assert.match(text, /git branch: n\/a/);
  assert.match(text, /changed files \(n\/a\)/);
  // real git helper outside any repository: still a snapshot, no crash
  const plain = tmp();
  const env2 = { ...isolatedEnv(plain), CLAUDE_PROJECT_DIR: plain };
  runHook(JSON.stringify({ session_id: 's8', cwd: plain, hook_event_name: 'PreCompact' }), env2, { now: T0, home: path.join(plain, 'userhome') });
  assert.equal(snapshotFiles(path.join(plain, 'userhome', '.claude', 'session-handoff', path.basename(plain))).length, 1);
});

test('status reports the latest snapshot', () => {
  const s = setup();
  s.append([assistant(150000)]);
  s.hook('PreCompact', T0, {}, { git: () => ({ branch: 'dev', head: 'h', changed: [] }) });
  const st = run('status', {}, { env: s.env, cwd: s.cwd }) as { latestSnapshot: string | null };
  assert.equal(st.latestSnapshot, snapshotFiles(s.handoffDir)[0]);
});

// C20 never breaks the session
for (const entry of [['scripts', 'hook.ts'], ['dist', 'hook.js']]) test(`hook process exits 0 on internal errors and bad input (${entry.join('/')})`, () => {
  const s = setup();
  s.append([assistant(190000)]);
  const stateAsFile = write(path.join(s.root, 'state-is-a-file'), 'x');
  const hookFile = path.resolve(import.meta.dirname, '..', ...entry);
  const call = (input: string, env: NodeJS.ProcessEnv) => spawnSync(process.execPath, [hookFile], { input, env: { ...process.env, ...env }, encoding: 'utf8' });
  const good = JSON.stringify({ session_id: 'x1', transcript_path: s.transcript, cwd: s.cwd, hook_event_name: 'Stop' });
  const r1 = call(good, { ...s.env, SESSION_HANDOFF_STATE_DIR: stateAsFile });
  assert.equal(r1.status, 0);
  assert.equal(r1.stdout.includes(SENTINEL), false);
  assert.equal(call('not json', s.env).status, 0);
  assert.equal(call('', s.env).status, 0);
  const r2 = call(good, s.env);
  assert.equal(r2.status, 0);
  assert.match(JSON.parse(r2.stdout).systemMessage, /Context is at/);
  assert.equal(call(JSON.stringify({ hook_event_name: 'PreCompact', cwd: path.join(s.root, 'nonexistent', 'x') }), s.env).status, 0);
});

test('hooks.json declares all five events with the shared script', () => {
  const h = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'hooks', 'hooks.json'), 'utf8')).hooks;
  assert.deepEqual(Object.keys(h).sort(), ['PostToolUse', 'PreCompact', 'SessionEnd', 'Stop', 'UserPromptSubmit']);
  assert.equal(h.PostToolUse[0].matcher, '*');
  for (const ev of Object.keys(h)) assert.match(h[ev][0].hooks[0].args.join(' '), /\$\{CLAUDE_PLUGIN_ROOT\}\/dist\/hook\.js/);
});

test('hooks.json uses exec form (no shell): command is a bare executable and the script path is in args', () => {
  const h = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'hooks', 'hooks.json'), 'utf8')).hooks;
  for (const ev of Object.keys(h)) {
    const hook = h[ev][0].hooks[0];
    assert.equal(hook.type, 'command');
    assert.equal(hook.command, 'node', `${ev}: command must be the bare executable name`);
    assert.ok(Array.isArray(hook.args) && hook.args.length === 1, `${ev}: args must be a one-element array`);
    assert.doesNotMatch(hook.command, /[\s"'$]/, `${ev}: command must not contain shell syntax`);
  }
});
