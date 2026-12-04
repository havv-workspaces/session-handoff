// CLI used by the skills so Claude never invents paths. All output is JSON on stdout.
// Usage: node scripts/handoff.ts <resolve|index|status|gitnexus|finish> [options]
import fs from 'node:fs';
import path from 'node:path';
import { buildResumePrompt, buildSpawnSpec, checkExecutable, currentChain, decideContinue, gitFingerprint, launch, resolveClaude } from './lib/chain.ts';
import type { FingerprintFn, SpawnFn } from './lib/chain.ts';
import { defaultWhich, openTerminal, terminalOpener, writeLauncher } from './lib/continue.ts';
import { claudeHome, contextWindowFor, loadConfig, normalizeHandoffDir } from './lib/config.ts';
import { runGitnexusIndex } from './lib/gitnexus.ts';
import { SLUG, updateIndex } from './lib/indexmd.ts';
import { gitignoreSuggestion, resolveHandoff } from './lib/paths.ts';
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
  const r = resolveHandoff(cwd, config, env.HOME || env.USERPROFILE || undefined);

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
        language: config.language,
        gitignoreSuggestion: gitignoreSuggestion(r, config),
        warnings,
      };
    }
    case 'index': {
      if (!args.slug || !args.title) throw new Error('index needs --slug and --title');
      const file = updateIndex(r.dir, { slug: args.slug, title: args.title, status: args.status ?? 'in-progress' });
      return { indexFile: file };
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
        note: 'transcript is the newest one for this directory unless --transcript is given',
      };
    }
    case 'finish': {
      if (!args.file) throw new Error('finish needs --file <handoff file>');
      const file = path.resolve(cwd, args.file);
      if (path.dirname(file) !== path.resolve(r.dir) || !fs.existsSync(file)) throw new Error(`handoff file must exist inside ${r.dir}`);
      const stFile = stateFile(env);
      const state = loadState(stFile);
      const fingerprint = (deps.fingerprint ?? gitFingerprint)(r.scopeRoot);
      const d = decideContinue({ continue: config.continue, maxChain: config.maxChain, chain: currentChain(env), state, fingerprint });
      saveState(stFile, state);
      const resumePrompt = buildResumePrompt(file, r.sharedFile);
      const resumeFile = file.replace(/\.md$/, '.resume.md');
      fs.writeFileSync(resumeFile, resumePrompt + '\n');
      const manual = `claude -p < "${resumeFile}"`;
      const platform = deps.platform ?? process.platform;
      const which = deps.which ?? defaultWhich(env, platform);
      // a launcher is always written, so the user can double-click it even when continue is off or blocked
      const lau = writeLauncher(file, { platform, cwd: r.scopeRoot, resumeFile, chain: d.action === 'spawn' ? d.chain : null, nextDepth: d.nextDepth });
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
      const logFile = file.replace(/\.md$/, '.next.log');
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
      throw new Error(`unknown command "${cmd}" (resolve|index|status|gitnexus|finish)`);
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
