import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { buildAll, ROOT } from '../scripts/build.ts';
import { assistant, isolatedEnv, tmp, write } from './helpers.ts';

const norm = (s: string) => s.replace(/\r\n/g, '\n');

// C21 the committed dist/ is exactly what the sources build to
test('dist/ is up to date with scripts/ (run `corepack pnpm build` if this fails)', async () => {
  const out = tmp();
  const built = await buildAll(out);
  assert.ok(built.length >= 3);
  for (const f of built) {
    const committed = path.join(ROOT, 'dist', path.basename(f));
    assert.ok(fs.existsSync(committed), `${path.basename(f)} missing in dist/`);
    assert.equal(norm(fs.readFileSync(committed, 'utf8')), norm(fs.readFileSync(f, 'utf8')), `dist/${path.basename(f)} is stale`);
  }
});

test('dist bundles depend only on Node builtins and hooks.json points at dist', () => {
  for (const f of ['hook.js', 'handoff.js']) {
    const text = fs.readFileSync(path.join(ROOT, 'dist', f), 'utf8');
    const reqs = [...text.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]);
    assert.ok(reqs.length > 0);
    for (const r of reqs) assert.match(r, /^node:/, `${f} requires ${r}`);
    assert.equal(text.includes('import.meta'), false);
  }
  const h = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks;
  for (const ev of Object.keys(h)) assert.match(h[ev][0].hooks[0].command, /dist\/hook\.js/);
});

function fixture() {
  const root = tmp();
  const env = { ...isolatedEnv(root), CLAUDE_PROJECT_DIR: path.join(root, 'proj') };
  fs.mkdirSync(path.join(root, 'proj', '.git'), { recursive: true });
  write(path.join(root, 'proj', '.claude', 'session-handoff.json'), JSON.stringify({ contextWindow: 200000 }));
  const transcript = write(path.join(root, 't.jsonl'), assistant(150000) + '\n');
  return { root, env, transcript, cwd: path.join(root, 'proj') };
}

const call = (script: string[], input: string, env: NodeJS.ProcessEnv, args: string[] = []) =>
  spawnSync(process.execPath, [path.join(ROOT, ...script), ...args], { input, env: { ...process.env, ...env }, encoding: 'utf8' });

test('dist/hook.js behaves like scripts/hook.ts (same stdout for every event)', () => {
  for (const event of ['Stop', 'UserPromptSubmit', 'PostToolUse', 'PreCompact', 'SessionEnd']) {
    const outs = [['scripts', 'hook.ts'], ['dist', 'hook.js']].map((entry) => {
      const f = fixture();
      const input = JSON.stringify({ session_id: 'sess-d', transcript_path: f.transcript, cwd: f.cwd, hook_event_name: event, trigger: 'manual', reason: 'other' });
      const r = call(entry, input, { ...f.env, CLAUDE_PLUGIN_ROOT: ROOT });
      assert.equal(r.status, 0);
      // paths differ per fixture and entry: compare shape, not temp paths
      return r.stdout.replace(/scripts[\/]+handoff\.ts|dist[\/]+handoff\.js/g, 'CLI');
    });
    assert.equal(outs[0], outs[1], event);
  }
});

test('dist/hook.js: PostToolUse throttle works across processes', () => {
  const f = fixture();
  const input = JSON.stringify({ session_id: 'sess-t', transcript_path: f.transcript, cwd: f.cwd, hook_event_name: 'PostToolUse' });
  const first = call(['dist', 'hook.js'], input, f.env);
  assert.match(first.stdout, /additionalContext/);
  const second = call(['dist', 'hook.js'], input, f.env);
  assert.equal(second.stdout, '');
  assert.equal(second.status, 0);
});

test('dist/handoff.js CLI matches the TypeScript CLI', () => {
  const f = fixture();
  const withCwd = (entry: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, ...entry), 'resolve', '--slug', 'job'], { cwd: f.cwd, env: { ...process.env, ...f.env }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.deepEqual(withCwd(['dist', 'handoff.js']), withCwd(['scripts', 'handoff.ts']));
  const bad = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'handoff.js'), 'nope'], { cwd: f.cwd, env: { ...process.env, ...f.env }, encoding: 'utf8' });
  assert.equal(bad.status, 1);
});
