# session-handoff

[Tiếng Việt](README.vi.md) · MIT licensed · version 0.2.x (early)

A [Claude Code](https://claude.com/claude-code) plugin that watches how full the context window is, saves a structured **handoff** ("memory") with a dedicated skill when a threshold is reached, suggests `/compact` or `/clear` with a reason, writes a resume prompt for the next session, and (only if you turn it on) can start that next session for you. A mechanical safety net (snapshot) is written before a compact or when a session ends.

> Not affiliated with or endorsed by Anthropic. Status: tested with an offline test suite and by running the hooks with fake stdin on Windows. Only one behaviour has been verified against a real Claude Code (`claude -p` reading its prompt from stdin, Windows, `claude.exe`); everything else is listed under [Not yet verified](#not-yet-verified).

## How it works

All hooks run the same local Node script (`dist/hook.js`, prebuilt from `scripts/hook.ts`). It never calls a model and needs no network. It reads only numeric fields from the transcript tail (`message.usage`, `model`, `timestamp`, `isSidechain`) and computes `% = (input + cache_read + cache_creation) / contextWindow` for the latest main assistant call. It does not read, write or log conversation content.

| Hook | What it does |
|---|---|
| `Stop` | After each turn, check the thresholds. `remind`: a `systemMessage` for the user. `auto`: block Stop once with an instruction to run the `handoff` skill (skipped when `stop_hook_active`). |
| `UserPromptSubmit` | Passes the pending reminder into Claude's context on the next turn (`additionalContext`) so Claude itself proposes compact or clear; also catches the threshold if Stop did not run. |
| `PostToolUse` | Catches a threshold crossed in the MIDDLE of a long turn. Throttled: it reads the transcript only when >= 5 s and >= 20 KB of growth have passed since the last read. It can only inject `additionalContext` (it cannot block). |
| `PreCompact` | Before a compact (manual or automatic): if there is no recent handoff (< 30 min) it writes a mechanical snapshot and tells you to run `/session-handoff:handoff` first if you want to keep reasons and decisions. It never blocks the compact. |
| `SessionEnd` | When a session ends: writes a snapshot if there is no recent handoff AND (context >= `remindAt` or there are uncommitted changes). |

- Each threshold (`remindAt`, `autoAt`) fires ONCE per session (state in `~/.claude/session-handoff/state.json`, old entries are cleaned up).
- `mode: off` disables every hook. `mode: remind` (default) reminds both you and Claude without blocking. `mode: auto` also instructs Claude to run `handoff` at `autoAt` (85%); with `continue: true` the skill calls `finish` to open the next session.
- Skills: `handoff` (save now, manually or when a hook tells Claude to; writes the handoff file, `INDEX.md`, `_shared.md` and the resume prompt) and `handoff-status` (current %, effective config, latest log and snapshot).

### Mechanical snapshots (PreCompact / SessionEnd)

`session-<id>-<time>.snapshot.md` next to the handoff, at most 5 per scope (the oldest is removed). Facts only: time, event (and a filtered trigger/reason), session id, transcript path, cwd, git branch, HEAD, NAMES of changed files (max 50, no diffs), context % when it can be computed. No conversation content, prompts or environment variable values. A snapshot is NOT a substitute for a real handoff (no decisions, reasons or task state).

## Memory hygiene (0.2.0)

The real cost of a handoff is the TOKENS the next session spends loading it (a ~15 KB handoff is about 4,200 tokens), not disk space. Principle: archive, never delete; anchor to git first, GitNexus only as a hint.

- **Structured decisions:** each decision is ONE stable, human- and CLI-parseable line:
  `- D1 [active] 2026-12-04 | text | why: reason | supersedes: D0 | anchors: src/a.ts, src/b.ts | head: <git sha>`.
  Status is `active|superseded|rejected`; superseded or rejected decisions keep one short line (`superseded-by: D1`, no anchors). Anchors are the files that make the decision true plus the `head` at save time. `_shared.md` uses the same convention (ids `S1...`, plus `affects:`). Old prose handoffs still work; they are simply "unstructured" and are not checked for staleness.
- **INDEX.md** has Tags, Area and Anchors columns and a status of `in-progress|done|blocked|superseded|archived` (old 4-column indexes are still read and migrated gradually).
- **On save,** the `handoff` skill reads the INDEX and only the related handoffs (`related --tags --area --files`) to spot superseded decisions, mark them, fold finished items into one line and record anchors for new decisions. It never reads every handoff and never reads `archive/`.
- `stale [--file F]`: for each `active` decision with anchors it runs `git diff --name-status <head>..HEAD -- <files>` (fixed argv, no shell) and reports "may be stale" with the files that changed or were deleted; without git or anchors it says "cannot check". With `gitnexusIndex: auto` and GitNexus detected it adds a best-effort hint. A resumed session is told to run `stale` first and trust only `[active]` entries after re-checking what was flagged.
- `budget` (also in `status`): bytes and ESTIMATED tokens (characters / 3.2) of each handoff and of `_shared.md`, with a warning above `maxHandoffTokens`.
- `prune [--confirm]`: DRY RUN by default. Archive candidates are `done` handoffs older than `archiveAfterDays`, fully superseded handoffs, their companion files (resume/launcher/log) and old snapshots/logs. Only with `--confirm` are they MOVED to `<handoffDir>/archive/` (renamed on collision, INDEX marked `archived`). No command deletes files; to restore, move the file back.
- **Limits:** process or policy decisions have no anchors so they cannot be checked; anchors are only hints (a decision can go stale without any anchor file changing); the token estimate is an approximation. Everything is local, offline, and reads only files in the handoff folder (never conversation content).

## Continuing in a new session (`continue`)

- The resume prompt is always written to `<handoffDir>/.../<slug>.resume.md`. `finish` also always writes a launcher next to the handoff, even when `continue` is off, for you to use yourself.
- `continueMode: headless` (default): runs `claude -p` in the background with a fixed argv (`-p`); the prompt is read from the `.resume.md` file and passed through STDIN (never in argv or a shell). A headless session is NOT interactive: it does not appear in the chat and asks no permission. stdout+stderr go to `<slug>.next.log` (first line: time, chainId, depth, cwd, the fixed command; no prompt or environment; rotated at 5 MB to `.log.1`).
- `continueMode: terminal`: opens an INTERACTIVE terminal window running the launcher `<slug>.continue.cmd` (Windows) / `.command` (macOS) / `.sh` (Linux). The launcher has a fixed `claude` command in the repo folder with a short starting prompt that points to `.resume.md`; embedded paths must contain only safe characters (letters, digits, space, `_ . : \ / -`), otherwise no launcher is created or opened. Openers: Windows `cmd /c start`, macOS `open -a Terminal`, Linux x-terminal-emulator, gnome-terminal, konsole, xterm in turn. If none is usable nothing is spawned and the launcher path is reported so you can double-click it.
- Windows: `claude.exe` is spawned directly (`shell:false`). The `claude.cmd` shim runs through `shell:true` only when the argv is entirely constant and the resolved absolute path has only safe characters. If it cannot be resolved safely nothing is spawned and the `.resume.md` file and a `claude -p < "<file>"` command are reported.
- Safety: `maxChain` caps the number of sessions in a chain (chainId + depth counter in the `SESSION_HANDOFF_CHAIN` environment variable); beyond it the chain stops and asks you to continue by hand. The chain also stops if `git status` + HEAD are unchanged between two consecutive handoffs. `continue` defaults to `false`.

## Important limits

- Hooks CANNOT type `/compact` or `/clear` for you. An "auto clear" is really: save a handoff, start a new session and leave the old one.
- Handoffs, headless logs (`.next.log`), snapshots and launchers contain data derived from conversations or local paths: DO NOT commit them to a public repo. By default they live in the global folder `~/.claude/session-handoff/` (outside any repo). If you set a relative `handoffDir` under `.claude/`, the skill reminds you to add it to `.gitignore` (it does not edit it for you); for `docs/handoff` the decision is yours.
- GitNexus (`gitnexusIndex: auto`): only runs when the user is detected to use GitNexus, and only indexes the repo/submodule being worked on.
- Whether the skill follows the decision-line format, marks `superseded` and reads only related handoffs depends on Claude following its instructions; the CLI only reads and checks, it does not enforce.

## Install

Requires Node >= 22.18 on PATH (it runs prebuilt JS, no build needed). Same commands on Windows, macOS and Linux:

```
claude plugin marketplace add https://github.com/havv-workspaces/session-handoff.git
claude plugin install session-handoff@session-handoff-marketplace
```

Update: `claude plugin update session-handoff@session-handoff-marketplace`. Or in a chat: `/plugin marketplace add <source>` then `/plugin install session-handoff@session-handoff-marketplace`. Installing from a local folder (`claude plugin marketplace add <path>`) can fail on Windows with EPERM while copying if the folder contains `node_modules` (only needed for development); delete it or use a clean clone. Validate the manifest with `claude plugin validate <path>`.

## Configuration

Precedence: `<project>/.claude/session-handoff.json` > `~/.claude/session-handoff.json` > defaults, except that the project file is untrusted: the behaviour keys (`mode`, `remindAt`, `autoAt`, `contextWindow`, `continue`, `continueMode`, `maxChain`, `gitnexusIndex`) are only honoured in the user file, and a project `handoffDir` must be a relative path inside the repo (see docs/config.md). Invalid values are ignored (the default is used) and a warning appears in the hook output; the hook never crashes. Unknown keys are ignored.

| Key | Default | Meaning |
|---|---|---|
| `mode` | `remind` | `off` / `remind` / `auto` |
| `remindAt` | `70` | context % that triggers a reminder, (0,100], must be < `autoAt` |
| `autoAt` | `85` | % at which Claude is told to run `handoff` (`auto` mode) |
| `contextWindow` | `1000000` | token count (>= 1000), or a per-model table `{ "default": 1000000, "haiku": 200000 }` (substring match, longest wins) |
| `maxChain` | `3` | max sessions in a continuation chain, 1..20 (the original counts as 1) |
| `continue` | `false` | open the next session automatically after a handoff in `auto` mode |
| `continueMode` | `headless` | `headless` (background, non-interactive, logged) or `terminal` (interactive window) |
| `handoffDir` | `~/.claude/session-handoff` | where handoffs are stored. `~`/absolute = global: `<handoffDir>/<projectSlug>/`, with `_shared.md` in `<handoffDir>/<root-repo-name>/`. Relative = from the repo root. No `..`, not a system folder |
| `perSubmodule` | `false` | relative `handoffDir` only: inside a submodule write to `<submodule>/<handoffDir>`; `_shared.md` stays at the root repo |
| `archiveAfterDays` | `30` | integer 1..3650: `prune` lists `done` handoffs older than this (and old snapshots/logs/resume/launcher files) as archive candidates |
| `maxHandoffTokens` | `3000` | integer 500..50000: estimated token budget for one handoff; `budget`/`prune` warn above it |
| `gitnexusIndex` | `off` | `auto`: run `gitnexus analyze` when GitNexus is detected (a `.gitnexus/` folder or the command on PATH) |
| `language` | `auto` | language of handoff content: `auto` (follow the user), `vi`, `en` |

Note on `contextWindow`: the default is 1,000,000 for every model. A 200K model needs `contextWindow: 200000` (or a per-model table), otherwise the % reads lower than reality and thresholds arrive late. Full contract: [docs/config.md](docs/config.md) and [schema/session-handoff.config.schema.json](schema/session-handoff.config.schema.json).

## Not yet verified

1. The hook stdin contains `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `stop_hook_active`; PreCompact has `trigger`, SessionEnd has `reason`.
2. `${CLAUDE_PLUGIN_ROOT}` is expanded in `hooks/hooks.json`. In SKILL.md it may not be; the skill has relative-path and hook-provided fallbacks.
3. The JSON outputs `systemMessage`, `decision: "block"` + `reason`, `hookSpecificOutput.additionalContext` are handled as designed (including `additionalContext` for PostToolUse and `systemMessage` for PreCompact).
4. The transcript line format (key names were checked against one real transcript; it can change between versions).
5. VERIFIED: `claude -p` reads its prompt from STDIN (Windows, `claude.exe`). NOT verified: `claude '<prompt>'` (positional starting prompt) in the launcher's interactive mode; the macOS/Linux terminal openers; `claude.cmd` through `shell:true`.
6. The `SESSION_HANDOFF_CHAIN` environment variable is inherited by `claude`'s child processes (Bash tool).
7. `gitnexus detect-changes --scope compare --base-ref <sha>` is the right syntax for the real GitNexus CLI (best effort, covered by a mock test); `git diff --name-status <sha>..HEAD` on macOS/Linux.
8. `handoff-status` takes the latest transcript of the current folder, which can be wrong with several sessions open.
- Tested on Windows only.

## Development

```
corepack pnpm install --ignore-workspace
corepack pnpm test         # node:test, offline, cleans its temp dirs, never touches the real ~/.claude
corepack pnpm typecheck
corepack pnpm validate     # plugin structure
corepack pnpm build        # bundle scripts/*.ts -> dist/*.js (esbuild)
```

Layout: `.claude-plugin/`, `hooks/`, `skills/`, `scripts/` (TypeScript sources + `lib/`), `dist/` (prebuilt JS, committed), `schema/`, `test/`, `docs/`. Design and definition of done: [docs/design.md](docs/design.md).

**When changing code:** edit only the `.ts` files in `scripts/`, then run `corepack pnpm build` and commit `dist/` too (hooks and skills run `dist/*.js`; a marketplace install has no build step and no `node_modules`). The `dist/ is up to date` test fails if dist drifts from the sources. The bundle is used because Node would otherwise strip types from `.ts` on every call (~100 ms, ~72 MB per hook, and PostToolUse runs after every tool call); the bundle is ~43-60 ms, ~51-59 MB (measurements in docs/design.md).

Releases: `.github/workflows/version-bump.yml` bumps the patch version on `dev` once per release cycle (it updates `package.json`, `plugin.json` and `marketplace.json` together); `.github/workflows/release.yml` publishes a GitHub Release once a day when the version on `main` has no tag yet.

## License

[MIT](LICENSE) © 2026 Vu Van Ha
