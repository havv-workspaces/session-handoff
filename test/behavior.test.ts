import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { buildResumePrompt, buildSpawnSpec, decideContinue, launch, parseChainEnv, CHAIN_ENV } from '../scripts/lib/chain.ts';
import { DEFAULTS } from '../scripts/lib/config.ts';
import type { Config } from '../scripts/lib/config.ts';
import { evaluate } from '../scripts/lib/decide.ts';
import { detectGitnexus, rootForbidsIndex, runGitnexusIndex, whichExe } from '../scripts/lib/gitnexus.ts';
import { loadState } from '../scripts/lib/state.ts';
import { run } from '../scripts/handoff.ts';
import { runHook } from '../scripts/hook.ts';
import { validatePlugin } from '../scripts/validate-plugin.ts';
import { assistant, isolatedEnv, SENTINEL, tmp, transcript, userLine, write } from './helpers.ts';

const PLAT = process.platform;
const shim = (dir: string) => write(path.join(dir, PLAT === 'win32' ? 'gitnexus.exe' : 'gitnexus'), '');
const cfg = (o: Partial<Config> = {}): Config => ({ ...DEFAULTS, ...o });
const emptyState = () => loadState(path.join(tmp(), 'none.json'));
const usage = (pct: number) => ({ tokens: pct * 2000, model: 'm', bytesRead: 1 });
const ev = (o: { pct: number; config?: Config; state?: ReturnType<typeof emptyState>; sid?: string; event?: string; active?: boolean; chain?: { chainId: string; depth: number } | null }) =>
  evaluate({
    input: { session_id: o.sid ?? 's', hook_event_name: o.event ?? 'Stop', stop_hook_active: o.active },
    config: o.config ?? cfg(),
    state: o.state ?? emptyState(),
    usage: usage(o.pct),
    pluginRoot: '/p',
    chain: o.chain ?? null,
  });

// C3/C4 thresholds and modes
test('percent = tokens / window', () => assert.equal(ev({ pct: 72.5 }).pct, 72.5));

test('remind fires once per session at remindAt, with compact/clear advice and reason', () => {
  const state = emptyState();
  assert.equal(ev({ pct: 69, state }).output, null);
  const a = ev({ pct: 71, state });
  assert.equal(a.fired, 'remind');
  const msg = (a.output as { systemMessage: string }).systemMessage;
  assert.match(msg, /\/compact/);
  assert.match(msg, /because/);
  assert.equal(ev({ pct: 75, state }).output, null); // once
  assert.equal(ev({ pct: 75, state, sid: 'other' }).fired, 'remind'); // other session independent
});

test('remind advises clear when near autoAt', () => {
  const msg = (ev({ pct: 90 }).output as { systemMessage: string }).systemMessage;
  assert.match(msg, /\/clear/);
});

test('auto mode: remind at remindAt, directive once at autoAt, block on Stop', () => {
  const state = emptyState();
  const config = cfg({ mode: 'auto' });
  assert.equal(ev({ pct: 72, state, config }).fired, 'remind');
  const b = ev({ pct: 86, state, config });
  assert.equal(b.fired, 'auto');
  const out = b.output as { decision: string; reason: string };
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /`handoff` skill NOW/);
  assert.equal(ev({ pct: 95, state, config }).output, null);
});

test('auto mode jumping straight past autoAt does not also remind', () => {
  const state = emptyState();
  const config = cfg({ mode: 'auto' });
  assert.equal(ev({ pct: 90, state, config }).fired, 'auto');
  assert.equal(ev({ pct: 91, state, config }).output, null);
});

test('stop_hook_active never blocks again; UserPromptSubmit uses additionalContext', () => {
  const config = cfg({ mode: 'auto' });
  const a = ev({ pct: 90, config, active: true }).output as Record<string, unknown>;
  assert.equal(a.decision, undefined);
  const u = ev({ pct: 90, config, event: 'UserPromptSubmit' }).output as { hookSpecificOutput: { additionalContext: string } };
  assert.match(u.hookSpecificOutput.additionalContext, /handoff/);
});

test('mode off is silent; chain limit mentioned in auto directive', () => {
  assert.equal(ev({ pct: 99, config: cfg({ mode: 'off' }) }).output, null);
  const o = ev({ pct: 90, config: cfg({ mode: 'auto', continue: true, maxChain: 3 }), chain: { chainId: 'c', depth: 2 } }).output as { reason: string };
  assert.match(o.reason, /chain limit is reached/);
  const o2 = ev({ pct: 90, config: cfg({ mode: 'auto', continue: true, maxChain: 3 }) }).output as { reason: string };
  assert.match(o2.reason, /finish --file/);
});

test('end to end through runHook: fires once, state persisted, invalid config reported', () => {
  const root = tmp();
  const env = { ...isolatedEnv(root), CLAUDE_PROJECT_DIR: path.join(root, 'proj') };
  const t = transcript(root, [userLine(), assistant(150000)]); // 75% of 200000
  const input = JSON.stringify({ session_id: 'sess-1', transcript_path: t, cwd: root, hook_event_name: 'Stop' });
  const first = JSON.parse(runHook(input, env).stdout);
  assert.match(first.systemMessage, /75%/);
  assert.equal(runHook(input, env).stdout, '');
  write(path.join(root, 'proj', '.claude', 'session-handoff.json'), '{bad');
  assert.match(JSON.parse(runHook(input, env).stdout).systemMessage, /invalid JSON/);
  const off = { ...env, CLAUDE_CONFIG_DIR: path.join(root, 'home2') };
  write(path.join(root, 'proj', '.claude', 'session-handoff.json'), JSON.stringify({ mode: 'off' }));
  assert.equal(runHook(input, off).stdout, '');
});

// C5 chain
test('maxChain and no-change stop', () => {
  const state = emptyState();
  const base = { continue: true, maxChain: 3, state, fingerprint: 'fp1' };
  const d0 = decideContinue({ ...base, chain: { chainId: 'c1', depth: 0 } });
  assert.equal(d0.action, 'spawn');
  assert.equal(d0.nextDepth, 1);
  const same = decideContinue({ ...base, chain: { chainId: 'c1', depth: 1 } });
  assert.equal(same.action, 'stop');
  assert.match(same.reason, /no repository changes/);
  const changed = decideContinue({ ...base, fingerprint: 'fp2', chain: { chainId: 'c1', depth: 1 } });
  assert.equal(changed.action, 'spawn');
  const limit = decideContinue({ ...base, fingerprint: 'fp3', chain: { chainId: 'c1', depth: 2 } });
  assert.equal(limit.action, 'stop');
  assert.match(limit.reason, /maxChain/);
  assert.equal(decideContinue({ ...base, continue: false, chain: { chainId: 'c2', depth: 0 } }).action, 'stop');
  assert.equal(decideContinue({ ...base, maxChain: 1, chain: { chainId: 'c3', depth: 0 } }).action, 'stop');
  assert.deepEqual(parseChainEnv({ [CHAIN_ENV]: 'abc-1:2' }), { chainId: 'abc-1', depth: 2 });
  assert.equal(parseChainEnv({ [CHAIN_ENV]: 'x y:2; rm' }), null);
});

// C10 spawn mock
test('spawn spec: no shell, prompt is one argv element, env chain, detached', () => {
  const nasty = 'a "b" $(rm -rf /) ; & | `x` \n end';
  const spec = buildSpawnSpec({ cwd: '/w', prompt: nasty, chain: { chainId: 'c1', depth: 0 }, nextDepth: 1, command: 'claude', env: { PATH: 'p' } });
  assert.equal(spec.options.shell, false);
  assert.equal(spec.options.detached, true);
  assert.deepEqual(spec.args, ['-p', nasty]);
  assert.equal(spec.options.cwd, '/w');
  assert.equal((spec.options.env as Record<string, string>)[CHAIN_ENV], 'c1:1');
  const calls: unknown[][] = [];
  let unref = 0;
  const res = launch(spec, (c, a, o) => (calls.push([c, a, o]), { pid: 7, unref: () => unref++ }));
  assert.deepEqual(res, { started: true, pid: 7 });
  assert.equal(unref, 1);
  assert.equal(calls.length, 1);
  assert.equal(launch({ ...spec, command: 'C:\\x\\claude.cmd' }, () => assert.fail('must not spawn')).started, false);
  assert.equal(launch(spec, () => { throw new Error('ENOENT'); }).started, false);
});

function handoffRepo(config: Record<string, unknown>) {
  const root = tmp();
  const env = { ...isolatedEnv(root), CLAUDE_PROJECT_DIR: path.join(root, 'proj') };
  fs.mkdirSync(path.join(root, 'proj', '.git'), { recursive: true });
  write(path.join(root, 'proj', '.claude', 'session-handoff.json'), JSON.stringify(config));
  return { root, env, cwd: path.join(root, 'proj') };
}

test('finish: spawns mocked claude with chain env; stops at maxChain; never when disabled', () => {
  const { env, cwd } = handoffRepo({ continue: true, maxChain: 2 });
  const r = run('resolve', { slug: 'job' }, { env, cwd }) as { file: string };
  write(r.file, '# job');
  const calls: { c: string; a: string[]; o: { env: Record<string, string> } }[] = [];
  const spawnFn = (c: string, a: string[], o: unknown) => (calls.push({ c, a, o: o as never }), { pid: 1, unref() {} });
  let out = run('finish', { file: r.file }, { env, cwd, spawnFn, fingerprint: () => 'f1' }) as { spawned: boolean; resumePrompt: string };
  assert.equal(out.spawned, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].a[1], /Continue the previous session/);
  assert.equal(calls[0].a[1], out.resumePrompt);
  const chainVal = calls[0].o.env[CHAIN_ENV];
  assert.match(chainVal, /:1$/);
  // the child (depth 1) finishing again hits maxChain=2
  out = run('finish', { file: r.file }, { env: { ...env, [CHAIN_ENV]: chainVal }, cwd, spawnFn, fingerprint: () => 'f2' }) as never;
  assert.equal(out.spawned, false);
  assert.equal(calls.length, 1);
  // disabled
  const off = handoffRepo({ continue: false });
  const r2 = run('resolve', { slug: 'j' }, { env: off.env, cwd: off.cwd }) as { file: string };
  write(r2.file, 'x');
  assert.equal((run('finish', { file: r2.file }, { env: off.env, cwd: off.cwd, spawnFn }) as { spawned: boolean }).spawned, false);
  assert.equal(calls.length, 1);
  assert.throws(() => run('finish', { file: path.join(cwd, 'elsewhere.md') }, { env, cwd, spawnFn }));
});

test('resume prompt references files', () => assert.match(buildResumePrompt('/a.md', '/_shared.md'), /\/a\.md.*\/_shared\.md/));

// CLI resolve/index/status
test('CLI resolve + index + status', () => {
  const { root, env, cwd } = handoffRepo({ handoffDir: 'docs/handoff', language: 'vi' });
  const r = run('resolve', { slug: 'x1' }, { env, cwd }) as { file: string; dir: string; language: string; gitignoreSuggestion: unknown };
  assert.equal(r.file, path.join(cwd, 'docs', 'handoff', 'x1.md'));
  assert.equal(r.language, 'vi');
  assert.equal(r.gitignoreSuggestion, null);
  assert.throws(() => run('resolve', { slug: '../bad' }, { env, cwd }));
  run('index', { slug: 'x1', title: 'T', status: 'done' }, { env, cwd });
  assert.match(fs.readFileSync(path.join(r.dir, 'INDEX.md'), 'utf8'), /\[x1\.md\]/);
  const t = transcript(root, [assistant(100000)]);
  const s = run('status', { transcript: t }, { env, cwd }) as { usage: { percent: number } };
  assert.equal(s.usage.percent, 50);
  assert.throws(() => run('nope', {}, { env, cwd }));
});

// C7 gitnexus
test('detect gitnexus via .gitnexus dir or PATH', () => {
  const repo = tmp();
  const empty = tmp();
  assert.deepEqual(detectGitnexus(repo, { PATH: empty }, PLAT), { found: false });
  fs.mkdirSync(path.join(repo, '.gitnexus'));
  assert.deepEqual(detectGitnexus(repo, { PATH: empty }, PLAT), { found: true, via: 'dir' });
  const bin = tmp();
  shim(bin);
  const d = detectGitnexus(tmp(), { PATH: bin }, PLAT);
  assert.equal(d.found, true);
  assert.equal(d.via, 'path');
  const winBin = tmp();
  write(path.join(winBin, 'gitnexus.CMD'), '');
  assert.equal(whichExe('gitnexus', { PATH: winBin, PATHEXT: '.EXE;.CMD' }, 'win32'), path.join(winBin, 'gitnexus.CMD'));
});

test('gitnexus run: off/undetected are silent no-ops; auto runs array args with timeout', () => {
  const noSpawn = (() => assert.fail('must not spawn')) as never;
  const repo = tmp();
  const bin = tmp();
  shim(bin);
  assert.equal(runGitnexusIndex({ mode: 'off', scopeRoot: repo, rootRepo: repo, env: { PATH: bin }, platform: PLAT }, noSpawn).ran, false);
  assert.equal(runGitnexusIndex({ mode: 'auto', scopeRoot: repo, rootRepo: repo, env: { PATH: tmp() }, platform: PLAT }, noSpawn).reason, 'gitnexus not detected');
  let seen: unknown[] = [];
  const spawnFn = ((c: string, a: string[], o: unknown) => ((seen = [c, a, o]), { status: 0 })) as never;
  const r = runGitnexusIndex({ mode: 'auto', scopeRoot: repo, rootRepo: repo, env: { PATH: bin }, platform: PLAT }, spawnFn);
  assert.equal(r.ran, true);
  assert.equal(r.ok, true);
  assert.deepEqual(seen[1], ['analyze']);
  const o = seen[2] as { shell: boolean; timeout: number; cwd: string };
  assert.equal(o.shell, false);
  assert.ok(o.timeout > 0);
  assert.equal(o.cwd, repo);
});

test('gitnexus: root forbidding index is skipped; submodule is indexed instead', () => {
  const root = tmp();
  write(path.join(root, 'CLAUDE.md'), '- Index/memory: chạy GitNexus riêng từng submodule; không index ở root.\n');
  assert.equal(rootForbidsIndex(root), true);
  assert.equal(rootForbidsIndex(tmp()), false);
  const bin = tmp();
  shim(bin);
  const env = { PATH: bin };
  const skipped = runGitnexusIndex({ mode: 'auto', scopeRoot: root, rootRepo: root, env, platform: PLAT }, (() => assert.fail('no')) as never);
  assert.equal(skipped.ran, false);
  assert.match(skipped.reason!, /forbids/);
  const sub = path.join(root, 'sub');
  let cwdSeen = '';
  const r = runGitnexusIndex({ mode: 'auto', scopeRoot: sub, rootRepo: root, env, platform: PLAT }, ((c: string, a: string[], o: { cwd: string }) => ((cwdSeen = o.cwd), { status: 0 })) as never);
  assert.equal(r.ran, true);
  assert.equal(cwdSeen, sub);
  const failed = runGitnexusIndex({ mode: 'auto', scopeRoot: sub, rootRepo: root, env, platform: PLAT }, (() => ({ status: 1 })) as never);
  assert.equal(failed.ok, false);
});

// C11 plugin structure
test('plugin structure validates', () => {
  const root = path.resolve(import.meta.dirname, '..');
  assert.deepEqual(validatePlugin(root), []);
  const skills = fs.readdirSync(path.join(root, 'skills'));
  assert.ok(skills.length <= 3);
  assert.ok(skills.includes('handoff'));
  assert.equal(SENTINEL.length > 10, true);
});
