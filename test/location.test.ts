import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { DEFAULTS, normalizeHandoffDir } from '../scripts/lib/config.ts';
import { gitignoreSuggestion, resolveHandoff, safeSlug } from '../scripts/lib/paths.ts';
import { run } from '../scripts/handoff.ts';
import { isolatedEnv, tmp, write } from './helpers.ts';

function tree() {
  const root = path.join(tmp(), 'My Work');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node', 'apps', 'sub'), { recursive: true });
  write(path.join(root, 'node', 'apps', 'sub', '.git'), 'gitdir: x\n');
  write(path.join(root, '.gitmodules'), '[submodule "sub"]\n\tpath = node/apps/sub\n');
  return { root, sub: path.join(root, 'node', 'apps', 'sub') };
}

test('default handoffDir is the global ~/.claude/session-handoff', () => assert.equal(DEFAULTS.handoffDir, '~/.claude/session-handoff'));

test('safeSlug replaces unsafe characters', () => {
  assert.equal(safeSlug('node/apps/agentdeck'), 'node-apps-agentdeck');
  assert.equal(safeSlug('My Work'), 'My-Work');
  assert.equal(safeSlug('..'), 'project');
  assert.equal(safeSlug(''), 'project');
});

test('global ~ dir: per-project folder, INDEX inside, _shared under root slug', () => {
  const { root, sub } = tree();
  const home = tmp();
  const cfg = { handoffDir: '~/.claude/session-handoff', perSubmodule: false };
  const g = path.join(home, '.claude', 'session-handoff');
  let r = resolveHandoff(path.join(sub, 'x'), cfg, home);
  assert.equal(r.global, true);
  assert.equal(r.projectSlug, 'node-apps-sub');
  assert.equal(r.dir, path.join(g, 'node-apps-sub'));
  assert.equal(r.indexFile, path.join(g, 'node-apps-sub', 'INDEX.md'));
  assert.equal(r.sharedFile, path.join(g, 'My-Work', '_shared.md'));
  r = resolveHandoff(root, { ...cfg, perSubmodule: true }, home); // perSubmodule irrelevant when global
  assert.equal(r.dir, path.join(g, 'My-Work'));
  assert.equal(r.sharedFile, path.join(g, 'My-Work', '_shared.md'));
  const single = tmp();
  fs.mkdirSync(path.join(single, '.git'));
  r = resolveHandoff(single, cfg, home);
  assert.equal(r.projectSlug, safeSlug(path.basename(single)));
  assert.equal(gitignoreSuggestion(r, { handoffDir: '~/.claude/session-handoff' }), null);
});

test('absolute global dir, and relative dir unchanged', () => {
  const { root, sub } = tree();
  const abs = path.join(tmp(), 'store');
  let r = resolveHandoff(sub, { handoffDir: abs.replace(/\\/g, '/'), perSubmodule: true }, tmp());
  assert.equal(r.dir, path.join(path.resolve(abs), 'node-apps-sub'));
  assert.equal(r.sharedFile, path.join(path.resolve(abs), 'My-Work', '_shared.md'));
  r = resolveHandoff(sub, { handoffDir: 'docs/handoff', perSubmodule: true }, tmp());
  assert.equal(r.global, false);
  assert.equal(r.dir, path.join(sub, 'docs', 'handoff'));
  assert.equal(r.sharedFile, path.join(root, 'docs', 'handoff', '_shared.md'));
  assert.equal(gitignoreSuggestion(resolveHandoff(sub, { handoffDir: '.claude/handoff', perSubmodule: false }, tmp()), { handoffDir: '.claude/handoff' }), '.claude/handoff/');
});

test('normalizeHandoffDir: kinds, traversal and system dirs', () => {
  assert.equal(normalizeHandoffDir('~/x/'), '~/x');
  assert.equal(normalizeHandoffDir('~'), '~');
  assert.equal(normalizeHandoffDir('./a//b'), 'a/b');
  for (const bad of ['../x', 'a/../../b', '~/../x', '/etc/passwd.d', 'C:\\Windows\\Temp', '/', '', '  ', 5]) assert.equal(typeof normalizeHandoffDir(bad), 'object', String(bad));
  assert.equal(normalizeHandoffDir('/opt/data/h'), '/opt/data/h');
});

function repo(config?: Record<string, unknown>) {
  const root = tmp();
  const env = { ...isolatedEnv(root), CLAUDE_PROJECT_DIR: path.join(root, 'proj') };
  fs.mkdirSync(path.join(root, 'proj', '.git'), { recursive: true });
  if (config) write(path.join(root, 'proj', '.claude', 'session-handoff.json'), JSON.stringify(config));
  return { root, env, cwd: path.join(root, 'proj') };
}

test('CLI resolve: default global dir is created under home; no gitignore hint', () => {
  const { root, env, cwd } = repo();
  const r = run('resolve', { slug: 's1' }, { env, cwd }) as { dir: string; file: string; global: boolean; projectSlug: string; gitignoreSuggestion: unknown; sharedFile: string };
  assert.equal(r.global, true);
  assert.equal(r.dir, path.join(root, 'userhome', '.claude', 'session-handoff', 'proj'));
  assert.equal(r.file, path.join(r.dir, 's1.md'));
  assert.ok(fs.statSync(r.dir).isDirectory());
  assert.ok(fs.statSync(path.dirname(r.sharedFile)).isDirectory());
  assert.equal(r.gitignoreSuggestion, null);
});

test('CLI --dir overrides config through the same validation', () => {
  const { root, env, cwd } = repo({ handoffDir: 'docs/handoff' });
  let r = run('resolve', { slug: 'a', dir: 'other/place' }, { env, cwd }) as { dir: string };
  assert.equal(r.dir, path.join(cwd, 'other', 'place'));
  const abs = path.join(root, 'abs-store').replace(/\\/g, '/');
  r = run('resolve', { slug: 'a', dir: abs }, { env, cwd }) as { dir: string };
  assert.equal(r.dir, path.join(path.resolve(abs), 'proj'));
  r = run('resolve', { slug: 'a', dir: '~/hand' }, { env, cwd }) as { dir: string };
  assert.equal(r.dir, path.join(root, 'userhome', 'hand', 'proj'));
  for (const bad of ['../escape', '/etc/handoff', '/', 'a/../..']) assert.throws(() => run('resolve', { dir: bad }, { env, cwd }), /invalid --dir/, bad);
  // without --dir the config applies
  assert.equal((run('resolve', {}, { env, cwd }) as { dir: string }).dir, path.join(cwd, 'docs', 'handoff'));
  // index honours --dir too
  run('index', { slug: 'a', title: 'T', dir: 'other/place' }, { env, cwd });
  assert.ok(fs.existsSync(path.join(cwd, 'other', 'place', 'INDEX.md')));
});
