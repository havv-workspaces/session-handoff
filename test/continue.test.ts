import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { buildSpawnSpec, CHAIN_ENV, launch, MAX_LOG_BYTES, rotateLog } from '../scripts/lib/chain.ts';
import { launcherContent, launcherExt, openTerminal, terminalOpener, writeLauncher } from '../scripts/lib/continue.ts';
import { run } from '../scripts/handoff.ts';
import { isolatedEnv, tmp, write } from './helpers.ts';

const DANGEROUS = /[&%^()`$;'!<>]/;

// C16 headless log
test('headless launch logs to <slug>.next.log via an fd; header has metadata only', () => {
  const d = tmp();
  const logFile = path.join(d, 'job.next.log');
  const prompt = 'PROMPT_BODY_THAT_MUST_NOT_BE_LOGGED';
  const spec = buildSpawnSpec({
    cwd: '/w', promptText: prompt, chain: { chainId: 'chain-1', depth: 0 }, nextDepth: 1, command: '/usr/bin/claude', logFile,
    env: { PATH: 'p', SECRET_TOKEN: 'TOKEN_VALUE_XYZ' }, now: new Date('2026-01-02T03:04:05Z'),
  });
  let seen: { stdio: unknown } = { stdio: null };
  const res = launch(spec, (_c, _a, o) => ((seen = { stdio: o.stdio }), { pid: 3, unref() {}, stdin: { end() {} } }));
  assert.equal(res.started, true);
  const stdio = seen.stdio as unknown[];
  assert.equal(stdio[0], 'pipe');
  assert.equal(typeof stdio[1], 'number');
  assert.equal(stdio[1], stdio[2]);
  const log = fs.readFileSync(logFile, 'utf8');
  assert.match(log, /2026-01-02T03:04:05\.000Z chainId=chain-1 depth=1 cwd=\/w command=\/usr\/bin\/claude -p/);
  assert.equal(log.includes(prompt), false);
  assert.equal(log.includes('TOKEN_VALUE_XYZ'), false);
  // appended on a second run
  launch(spec, () => ({ pid: 4, unref() {}, stdin: { end() {} } }));
  assert.equal(fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length, 2);
});

test('log rotation when over the size limit', () => {
  const d = tmp();
  const f = path.join(d, 'x.next.log');
  write(f, 'a'.repeat(50));
  rotateLog(f, 10);
  assert.equal(fs.existsSync(f), false);
  assert.equal(fs.readFileSync(`${f}.1`, 'utf8').length, 50);
  write(f, 'small');
  rotateLog(f, 10);
  assert.equal(fs.existsSync(f), true);
  assert.equal(MAX_LOG_BYTES, 5 * 1024 * 1024);
  const big = path.join(d, 'big.next.log');
  write(big, 'z'.repeat(MAX_LOG_BYTES + 1));
  const spec = buildSpawnSpec({ cwd: '/w', promptText: 'p', chain: { chainId: 'c', depth: 0 }, nextDepth: 1, command: '/c', logFile: big });
  launch(spec, () => ({ pid: 1, unref() {}, stdin: null }));
  assert.ok(fs.statSync(big).size < 1000);
  assert.equal(fs.statSync(`${big}.1`).size, MAX_LOG_BYTES + 1);
});

// C17 terminal mode
test('launcher content per OS: fixed command, safe paths, env line only with a chain', () => {
  const base = { cwd: '/home/u/proj', resumeFile: '/home/u/h/job.resume.md', chain: { chainId: 'c-1', depth: 0 }, nextDepth: 1 };
  const sh = launcherContent({ ...base, platform: 'linux' })!;
  assert.match(sh, /^#!\/bin\/sh\ncd '\/home\/u\/proj' \|\| exit 1\nexport SESSION_HANDOFF_CHAIN=c-1:1\nexec claude 'Continue the previous session\. Read \/home\/u\/h\/job\.resume\.md and follow it\.'\n$/);
  assert.equal(launcherContent({ ...base, platform: 'darwin' }), sh);
  const win = launcherContent({ platform: 'win32', cwd: 'C:\\Users\\a b\\proj', resumeFile: 'C:\\h\\job.resume.md', chain: { chainId: 'c-1', depth: 0 }, nextDepth: 1, claudePath: 'C:\\Tools\\npm\\claude.cmd' })!;
  assert.equal(win, ['@echo off', 'set NoDefaultCurrentDirectoryInExePath=1', 'cd /d "C:\\Users\\a b\\proj"', `set ${CHAIN_ENV}=c-1:1`, 'call "C:\\Tools\\npm\\claude.cmd" "Continue the previous session. Read C:\\h\\job.resume.md and follow it."', ''].join('\r\n'));
  assert.equal(launcherContent({ ...base, chain: null, platform: 'linux' })!.includes(CHAIN_ENV), false);
  for (const text of [sh, win]) {
    const body = text.replace(/#!\/bin\/sh|"[^"\n]*"|'[^'\n]*'/g, ''); // quotes themselves are the fixed wrapper
    assert.equal(DANGEROUS.test(body.replace(/[\r\n]/g, '')), false, body);
  }
  assert.equal(launcherExt('win32'), 'cmd');
  assert.equal(launcherExt('darwin'), 'command');
  assert.equal(launcherExt('linux'), 'sh');
});

test('launcher refuses unsafe paths', () => {
  for (const bad of ['/a&b', '/a%b', '/a^b', '/a"b', '/a(b)', '/a`b', '/a$b', '/a;b', "/a'b", '/a!b']) {
    assert.equal(launcherContent({ platform: 'linux', cwd: bad, resumeFile: '/ok/r.md', chain: null, nextDepth: 1 }), null, bad);
    assert.equal(launcherContent({ platform: 'win32', cwd: 'C:\\ok', resumeFile: bad, chain: null, nextDepth: 1, claudePath: 'C:\\c\\claude.cmd' }), null, bad);
  }
  const d = tmp();
  const h = path.join(d, 'job.md');
  const w = writeLauncher(h, { platform: 'linux', cwd: '/x&y', resumeFile: '/ok/r.md', chain: null, nextDepth: 1 });
  assert.equal(w.file, null);
  assert.equal(fs.readdirSync(d).length, 0);
});

test('writeLauncher: name by OS, executable on posix', () => {
  const d = tmp();
  const h = path.join(d, 'job.md');
  const input = { cwd: d, resumeFile: path.join(d, 'job.resume.md'), chain: null, nextDepth: 1 };
  for (const [plat, ext] of [['win32', 'cmd'], ['darwin', 'command'], ['linux', 'sh']] as const) {
    const w = writeLauncher(h, { ...input, platform: plat, claudePath: 'C:\\c\\claude.cmd' });
    assert.equal(w.file, path.join(d, `job.continue.${ext}`));
    assert.ok(fs.existsSync(w.file!));
    if (plat !== 'win32' && process.platform !== 'win32') assert.ok((fs.statSync(w.file!).mode & 0o111) !== 0);
  }
});

test('terminal opener per OS: argv only, no shell, fallbacks, none', () => {
  const L = '/h/job.continue.sh';
  assert.deepEqual(terminalOpener('win32', 'C:\\h\\job.continue.cmd', () => null, { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }), { command: 'C:\\Windows\\System32\\cmd.exe', args: ['/d', '/c', 'start', '', 'C:\\h\\job.continue.cmd'] });
  assert.deepEqual(terminalOpener('darwin', '/h/job.continue.command', (n) => (n === 'open' ? '/usr/bin/open' : null)), { command: '/usr/bin/open', args: ['-a', 'Terminal', '/h/job.continue.command'] });
  assert.equal(terminalOpener('darwin', L, () => null), null);
  assert.deepEqual(terminalOpener('linux', L, (n) => (n === 'konsole' ? '/usr/bin/konsole' : n === 'xterm' ? '/usr/bin/xterm' : null)), { command: '/usr/bin/konsole', args: ['-e', L] });
  assert.deepEqual(terminalOpener('linux', L, (n) => (n === 'x-terminal-emulator' ? '/etc/x' : '/usr/bin/' + n)), { command: '/etc/x', args: ['-e', L] });
  assert.deepEqual(terminalOpener('linux', L, (n) => (n === 'gnome-terminal' ? '/usr/bin/gt' : null)), { command: '/usr/bin/gt', args: ['--', L] });
  assert.equal(terminalOpener('linux', L, () => null), null);
  assert.equal(terminalOpener('linux', '/h/a&b.sh', () => '/usr/bin/xterm'), null);
  let seen: unknown[] = [];
  const res = openTerminal({ command: '/usr/bin/xterm', args: ['-e', L] }, (c, a, o) => ((seen = [c, a, o]), { pid: 1, unref() {} }));
  assert.equal(res.started, true);
  assert.deepEqual((seen[2] as { shell: boolean }).shell, false);
  assert.equal(openTerminal({ command: 'x', args: [] }, () => { throw new Error('boom'); }).started, false);
});

function repo(config: Record<string, unknown>) {
  const root = tmp();
  const env = { ...isolatedEnv(root), CLAUDE_PROJECT_DIR: path.join(root, 'proj'), SECRET_TOKEN: 'TOKEN_VALUE_XYZ' };
  fs.mkdirSync(path.join(root, 'proj', '.git'), { recursive: true });
  write(path.join(root, 'home', 'session-handoff.json'), JSON.stringify(config));
  return { root, env, cwd: path.join(root, 'proj') };
}

test('finish in terminal mode: launcher written, opener spawned with constant argv; chain limit and no-opener respected', () => {
  const { env, cwd } = repo({ continue: true, continueMode: 'terminal', maxChain: 2 });
  const r = run('resolve', { slug: 'job' }, { env, cwd }) as { file: string };
  write(r.file, '# job');
  const calls: { c: string; a: string[]; o: { shell: boolean } }[] = [];
  const spawnFn = (c: string, a: string[], o: unknown) => (calls.push({ c, a, o: o as never }), { pid: 1, unref() {} });
  const which = (n: string) => (n === 'xterm' ? '/usr/bin/xterm' : null);
  const out = run('finish', { file: r.file }, { env, cwd, spawnFn, which, platform: 'linux', fingerprint: () => 'f1' }) as { spawned: boolean; launcherFile: string; logFile: unknown; resumePrompt: string };
  assert.equal(out.spawned, true);
  assert.equal(out.launcherFile, r.file.replace(/\.md$/, '.continue.sh'));
  assert.equal(out.logFile, null);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].a, ['-e', out.launcherFile]);
  assert.equal(calls[0].o.shell, false);
  assert.equal(JSON.stringify(calls).includes('Continue the previous session'), false);
  const text = fs.readFileSync(out.launcherFile, 'utf8');
  assert.match(text, /export SESSION_HANDOFF_CHAIN=[\w-]+:1\n/);
  assert.equal(text.includes('TOKEN_VALUE_XYZ'), false);
  // second link of the chain hits maxChain=2: launcher still written, but no spawn and no chain env
  const chainEnv = { ...env, [CHAIN_ENV]: text.match(/SESSION_HANDOFF_CHAIN=([\w:-]+)/)![1] };
  const stop = run('finish', { file: r.file }, { env: chainEnv, cwd, spawnFn, which, platform: 'linux', fingerprint: () => 'f2' }) as { spawned: boolean; launcherFile: string };
  assert.equal(stop.spawned, false);
  assert.equal(calls.length, 1);
  assert.equal(fs.readFileSync(stop.launcherFile, 'utf8').includes(CHAIN_ENV), false);
  // no opener available
  const none = run('finish', { file: r.file }, { env, cwd: cwd, spawnFn, which: () => null, platform: 'linux', fingerprint: () => 'f3' }) as { spawned: boolean; reason: string };
  assert.equal(none.spawned, false);
  assert.match(none.reason, /no terminal opener/);
  assert.match(none.reason, /job\.continue\.sh/);
  assert.equal(calls.length, 1);
});

test('finish: continue off still writes the launcher and prints launcherFile', () => {
  const { env, cwd } = repo({ continue: false });
  const r = run('resolve', { slug: 'job' }, { env, cwd }) as { file: string };
  write(r.file, '# job');
  const out = run('finish', { file: r.file }, { env, cwd, platform: 'win32', claudePath: 'C:\\Tools\\claude.cmd', spawnFn: () => assert.fail('no spawn'), fingerprint: () => 'f' }) as { spawned: boolean; launcherFile: string };
  assert.equal(out.spawned, false);
  assert.equal(out.launcherFile, r.file.replace(/\.md$/, '.continue.cmd'));
  assert.match(fs.readFileSync(out.launcherFile, 'utf8'), /^@echo off\r\nset NoDefaultCurrentDirectoryInExePath=1\r\ncd \/d [^\r\n]+\r\ncall "C:\\Tools\\claude\.cmd" "/);
});

test('finish headless: logFile reported, written next to the handoff; status shows latest log', () => {
  const { env, cwd } = repo({ continue: true });
  const r = run('resolve', { slug: 'job' }, { env, cwd }) as { file: string };
  write(r.file, '# job');
  const spawnFn = () => ({ pid: 1, unref() {}, stdin: { end() {} } });
  const out = run('finish', { file: r.file }, { env, cwd, spawnFn, claudePath: path.resolve('/usr/bin/claude'), fingerprint: () => 'f1' }) as { spawned: boolean; logFile: string };
  assert.equal(out.spawned, true);
  assert.equal(out.logFile, r.file.replace(/\.md$/, '.next.log'));
  assert.ok(fs.existsSync(out.logFile));
  const st = run('status', {}, { env, cwd }) as { latestLog: string };
  assert.equal(st.latestLog, out.logFile);
});
