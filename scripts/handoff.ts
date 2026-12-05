// CLI used by the skills so Claude never invents paths. All output is JSON on stdout.
// Usage: node dist/handoff.js <resolve|index|related|budget|prune|stale|status|gitnexus|finish> [options]
import fs from 'node:fs';
import path from 'node:path';
import { buildResumePrompt, buildSpawnSpec, checkExecutable, currentChain, decideContinue, gitFingerprint, launch, resolveClaude } from './lib/chain.ts';
import type { FingerprintFn, SpawnFn } from './lib/chain.ts';
import { defaultWhich, launcherExt, openTerminal, resolveLauncherClaude, terminalOpener, writeLauncher } from './lib/continue.ts';
import { claudeHome, contextWindowFor, loadConfig, normalizeHandoffDir } from './lib/config.ts';
import { gitnexusDetectChanges, runGitnexusIndex } from './lib/gitnexus.ts';
import type { SpawnSyncFn } from './lib/gitnexus.ts';
import { activeAnchors, parseDecisions } from './lib/decisions.ts';
import { budget, listHandoffs, prune, related, runGit, staleCheck } from './lib/hygiene.ts';
import type { GitRun } from './lib/hygiene.ts';
import { readIndex, SLUG, STATUSES, updateIndex } from './lib/indexmd.ts';
import { gitignoreSuggestion, resolveHandoff } from './lib/paths.ts';
import { isInsideDir, isLink, samePath, writeFileSafe } from './lib/pathutil.ts';
import { latestSnapshot } from './lib/snapshot.ts';
import { loadState, saveState, stateFile } from './lib/state.ts';
import { readLatestUsage } from './lib/usage.ts';

type Args = Record<string, string>;

export function parseArgs(argv: string[]): Args {
  const a: Args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const next = argv[i + 1];
      a[argv[i].slice(2)] = next !== undefined && !next.startsWith('--') ? argv[++i] : 'true';
    }
  }
  return a;
}

export interface Deps {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  spawnFn?: SpawnFn;
  claudePath?: string | null;
  platform?: NodeJS.Platform;
  fingerprint?: FingerprintFn;
  which?: (name: string) => string | null;
  git?: GitRun;
  gitnexusSpawn?: SpawnSyncFn;
  now?: number;
}

/** Newest <slug>.next.log in the handoff dir (log of a headless continuation), or null. */
export function latestLog(dir: string): string | null {
  try {
    const logs = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.next.log'))
      .map((f) => ({ f: path.join(dir, f), t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    return logs[0]?.f ?? null;
  } catch {
    return null;
  }
}

/** Newest transcript of this cwd under ~/.claude/projects (approximation of "the current session"). */
export function newestTranscript(cwd: string, env: NodeJS.ProcessEnv): string | null {
  const dir = path.join(claudeHome(env), 'projects', path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-'));
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => ({ f: path.join(dir, f), t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    return files[0]?.f ?? null;
  } catch {
    return null;
  }
}

export function run(cmd: string, args: Args, deps: Deps = {}): unknown {
  const env = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();
  const projectDir = env.CLAUDE_PROJECT_DIR || cwd;
  const { config, warnings, sources } = loadConfig(projectDir, env);
  if (args.dir !== undefined) {
    // --dir overrides handoffDir for this run, through the same validation as the config file
    const d = normalizeHandoffDir(args.dir);
    if (typeof d !== 'string') throw new Error(`invalid --dir: ${d.error}`);
    config.handoffDir = d;
  }
  const r = resolveHandoff(cwd, config, env.HOME || env.USERPROFILE || undefined, claudeHome(env));

  switch (cmd) {
    case 'resolve': {
      if (args.slug && !SLUG.test(args.slug)) throw new Error(`invalid slug "${args.slug}"`);
      fs.mkdirSync(r.dir, { recursive: true });
      fs.mkdirSync(path.dirname(r.sharedFile), { recursive: true });
      return {
        dir: r.dir,
        file: args.slug ? path.join(r.dir, `${args.slug}.md`) : null,
        sharedFile: r.sharedFile,
        sharedExists: fs.existsSync(r.sharedFile),
        indexFile: r.indexFile,
        scopeRoot: r.scopeRoot,
        rootRepo: r.rootRepo,
        isSubmodule: r.isSubmodule,
        global: r.global,
        projectSlug: r.projectSlug,
        submodulePath: r.submodulePath ?? null,
        head: (deps.git ?? runGit)(r.scopeRoot, ['rev-parse', 'HEAD']).stdout.trim() || null,
        language: config.language,
        gitignoreSuggestion: gitignoreSuggestion(r, config),
        warnings,
      };
    }
    case 'index': {
      if (!args.slug || !args.title) throw new Error('index needs --slug and --title');
      if (!SLUG.test(args.slug)) throw new Error(`invalid slug "${args.slug}"`);
      const status = args.status ?? 'in-progress';
      if (!(STATUSES as readonly string[]).includes(status)) throw new Error(`invalid --status "${status}" (${STATUSES.join('|')})`);
      const hf = path.join(r.dir, `${args.slug}.md`);
      const anchors = fs.existsSync(hf) ? activeAnchors(parseDecisions(fs.readFileSync(hf, 'utf8')).decisions).length : undefined;
      const file = updateIndex(r.dir, {
        slug: args.slug,
        title: args.title,
        status,
        tags: args.tags !== undefined ? args.tags.split(',') : undefined,
        area: args.area,
        anchors,
      });
      return { indexFile: file };
    }
    case 'related': {
      const list = (v?: string) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : []);
      return { dir: r.dir, related: related(r.dir, { tags: list(args.tags), area: args.area, files: list(args.files) }) };
    }
    case 'budget':
      return budget(r.dir, r.sharedFile, config.maxHandoffTokens);
    case 'prune':
      return prune({ dir: r.dir, archiveAfterDays: config.archiveAfterDays, maxHandoffTokens: config.maxHandoffTokens, confirm: args.confirm === 'true', now: deps.now });
    case 'stale': {
      const files: { file: string; cwd: string }[] = [];
      if (args.file) {
        const f = SLUG.test(args.file) ? path.join(r.dir, `${args.file}.md`) : path.resolve(cwd, args.file);
        const isShared = samePath(f, r.sharedFile);
        if (!isShared && !isInsideDir(f, r.dir, { direct: true })) throw new Error(`stale only reads files inside ${r.dir}`);
        if (!fs.existsSync(f)) throw new Error(`no such handoff file: ${f}`);
        files.push({ file: f, cwd: isShared ? r.rootRepo : r.scopeRoot });
      } else {
        const rows = new Map(readIndex(r.dir).map((x) => [x.slug, x.status]));
        for (const slug of listHandoffs(r.dir)) {
          const st = rows.get(slug);
          if (st === 'done' || st === 'superseded' || st === 'archived') continue;
          files.push({ file: path.join(r.dir, `${slug}.md`), cwd: r.scopeRoot });
        }
        if (fs.existsSync(r.sharedFile)) files.push({ file: r.sharedFile, cwd: r.rootRepo });
      }
      return staleCheck({
        files,
        git: deps.git,
        hint: (head) => gitnexusDetectChanges({ mode: config.gitnexusIndex, scopeRoot: r.scopeRoot, rootRepo: r.rootRepo, baseRef: head, env }, deps.gitnexusSpawn),
      });
    }
    case 'gitnexus':
      return runGitnexusIndex({ mode: config.gitnexusIndex, scopeRoot: r.scopeRoot, rootRepo: r.rootRepo, env });
    case 'status': {
      const transcript = args.transcript ?? newestTranscript(cwd, env);
      const usage = transcript ? readLatestUsage(transcript) : null;
      const window = contextWindowFor(config, usage?.model);
      return {
        transcript,
        usage: usage ? { tokens: usage.tokens, model: usage.model ?? null, window, percent: Math.round((usage.tokens / window) * 1000) / 10 } : null,
        config,
        configSources: sources,
        warnings,
        resolved: { dir: r.dir, sharedFile: r.sharedFile, scopeRoot: r.scopeRoot, rootRepo: r.rootRepo },
        chain: currentChain(env),
        latestLog: latestLog(r.dir),
        latestSnapshot: latestSnapshot(r.dir),
        budget: (({ totalTokens, warnings: w, advice }) => ({ totalTokens, warnings: w, advice }))(budget(r.dir, r.sharedFile, config.maxHandoffTokens)),
        note: 'transcript is the newest one for this directory unless --transcript is given',
      };
    }
    case 'finish': {
      if (!args.file) throw new Error('finish needs --file <handoff file>');
      const file = path.resolve(cwd, args.file);
      if (!/\.md$/.test(file)) throw new Error('finish accepts only a .md handoff file');
      if (!isInsideDir(file, r.dir, { direct: true }) || !fs.existsSync(file)) throw new Error(`handoff file must exist inside ${r.dir}`);
      const resumeFile = file.replace(/\.md$/, '.resume.md');
      const logFile = file.replace(/\.md$/, '.next.log');
      const launcherPath = file.replace(/\.md$/, `.continue.${launcherExt(deps.platform ?? process.platform)}`);
      for (const out of [resumeFile, logFile, launcherPath]) {
        if (samePath(out, file)) throw new Error(`refusing: derived output ${out} equals the handoff file`);
        if (isLink(out)) throw new Error(`refusing: derived output ${out} is a symlink`);
      }
      const stFile = stateFile(env);
      const state = loadState(stFile);
      const fingerprint = (deps.fingerprint ?? gitFingerprint)(r.scopeRoot);
      const d = decideContinue({ continue: config.continue, maxChain: config.maxChain, chain: currentChain(env), state, fingerprint });
      saveState(stFile, state);
      const cliPath = path.resolve(env.CLAUDE_PLUGIN_ROOT || path.join(import.meta.dirname, '..'), 'dist', 'handoff.js');
      const resumePrompt = buildResumePrompt(file, r.sharedFile, cliPath);
      writeFileSafe(resumeFile, resumePrompt + '\n');
      const manual = `claude -p < "${resumeFile}"`;
      const platform = deps.platform ?? process.platform;
      const which = deps.which ?? defaultWhich(env, platform);
      // a launcher is always written, so the user can double-click it even when continue is off or blocked
      const launcherClaude = platform === 'win32' ? (deps.claudePath !== undefined ? deps.claudePath : resolveLauncherClaude(env, platform, r.scopeRoot)) : null;
      const lau = writeLauncher(file, { platform, cwd: r.scopeRoot, resumeFile, chain: d.action === 'spawn' ? d.chain : null, nextDepth: d.nextDepth, claudePath: launcherClaude });
      const base = {
        decision: d.action,
        reason: d.reason,
        chainId: d.chain.chainId,
        depth: d.chain.depth,
        resumePrompt,
        resumeFile,
        manualCommand: manual,
        launcherFile: lau.file,
        logFile: null as string | null,
        continueMode: config.continueMode,
        spawned: false,
      };
      if (d.action !== 'spawn') return base;
      if (config.continueMode === 'terminal') {
        if (!lau.file) return { ...base, reason: `${lau.reason}; run manually: ${manual}` };
        const opener = terminalOpener(platform, lau.file, which, env);
        if (!opener) return { ...base, reason: `no terminal opener found; open the launcher yourself: ${lau.file}` };
        const res = openTerminal(opener, deps.spawnFn);
        return { ...base, spawned: res.started, reason: res.started ? 'interactive terminal opened with the launcher' : `${res.reason ?? 'open failed'}; open the launcher yourself: ${lau.file}` };
      }
      const claude = deps.claudePath !== undefined ? deps.claudePath : resolveClaude(env, platform);
      const exe = checkExecutable(claude, platform);
      if (!exe || !claude) return { ...base, reason: `no safe claude executable resolved; run manually: ${manual}` };
      const spec = buildSpawnSpec({ cwd: r.scopeRoot, promptText: fs.readFileSync(resumeFile, 'utf8'), chain: d.chain, nextDepth: d.nextDepth, command: claude, shell: exe.shell, env, logFile });
      const res = launch(spec, deps.spawnFn);
      return {
        ...base,
        logFile: res.started ? logFile : null,
        spawned: res.started,
        reason: res.started ? 'next session started headless (claude -p, prompt via stdin); output goes to logFile' : `${res.reason ?? 'spawn failed'}; run manually: ${manual}`,
      };
    }
    default:
      throw new Error(`unknown command "${cmd}" (resolve|index|related|budget|prune|stale|status|gitnexus|finish)`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  try {
    process.stdout.write(JSON.stringify(run(process.argv[2] ?? '', parseArgs(process.argv.slice(3))), null, 2) + '\n');
  } catch (e) {
    process.stderr.write(`handoff: ${(e as Error).message}\n`);
    process.exit(1);
  }
}
