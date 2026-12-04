---
name: handoff
description: Use when a hook says the context window is filling up, or when the user asks to save session memory, hand off, or prepare to continue in a fresh session. Writes a structured handoff with anchored decisions, updates INDEX.md and the shared handoff, retires superseded decisions, and produces a resume prompt.
---

# Handoff

Save everything a fresh session needs to continue this work without the conversation. Be factual: record what was actually said and decided, never invent. Tokens are the real cost of memory: a next session pays to read every line, so keep entries short and retire what is no longer true.

## Scripts (never invent paths)

All paths come from the helper CLI. Locate it as `${CLAUDE_PLUGIN_ROOT}/dist/handoff.js`; if that variable is not expanded, use `../../dist/handoff.js` relative to this SKILL.md, or the path given in the hook message. Run with `node`. If the repo's CLAUDE.md names a handoff directory, pass it as `--dir <path>` to EVERY command below; never invent a directory yourself.

## Decision line format

Each decision in the **Decisions** section (and in `_shared.md`) is ONE line, readable by humans and parsed by the CLI:

```
- D1 [active] 2026-12-04 | <what was decided> | why: <reason, and the alternatives rejected> | anchors: src/a.ts, src/b.ts | head: <git sha>
- D2 [superseded] 2026-11-30 | <what, in a few words> | why: <why it was replaced> | superseded-by: D1
- D3 [rejected] 2026-11-29 | <what> | why: <why not>
```

- Ids: `D<n>` in a handoff, `S<n>` in `_shared.md` (shared entries also carry `affects: <parts>`). Status: `active` | `superseded` | `rejected`. Date: `YYYY-MM-DD`.
- Links: `supersedes: D1` / `superseded-by: D2`, or `<slug>#D2` to point into another handoff.
- Anchors = the files that make the decision true (relative paths, no `..`), `head` = the git HEAD sha when you saved (from `resolve`). A decision with no anchors (a process or policy rule) simply has none; it cannot be checked for staleness.
- A superseded or rejected decision keeps only that one short line (what, when, why replaced), never its original prose, and no anchors.
- Never put ` | ` inside a field.

## Steps

1. Pick a slug for this piece of work: lowercase `[a-z0-9._-]`, max 80 chars, e.g. `auth-refactor`. If a handoff for this work already exists (see step 3), reuse its slug and UPDATE the file instead of creating another.
2. `node <cli> resolve --slug <slug> [--dir <path>]` -> JSON with `file`, `dir`, `sharedFile`, `sharedExists`, `indexFile`, `head`, `language`, `gitignoreSuggestion`, `warnings`. Use exactly these paths.
   - The default location is the user's global folder (`~/.claude/session-handoff/<project>/`), outside any repo, so nothing needs ignoring. If `gitignoreSuggestion` is a string (repo-relative dir under `.claude/`): tell the user once that handoffs contain content derived from the conversation, and suggest adding that line to `.gitignore`. Do NOT edit `.gitignore` without asking.
   - If `warnings` is non-empty, mention them briefly.
3. Find related memory WITHOUT reading everything: read `indexFile` (it is short), then run `node <cli> related --tags <a,b> --area <x> --files <changed,files> [--dir <path>]` with the tags/area/files of the work you are saving. Read ONLY the handoffs it returns (and only their Decisions sections), plus `sharedFile` if it exists. Never read `archive/` and never read unrelated handoffs.
   - If a decision you made contradicts or replaces an old one: rewrite the old line as `[superseded]` (one short line, with `superseded-by`), and give the new decision `supersedes`. Do this in the file that holds the old decision, editing only that line.
   - Fold resolved items: Done/solved entries from earlier saves become one short line (or disappear if no longer useful); do not keep their prose.
   - Older free-form handoffs (no decision lines) stay usable; do not rewrite them unless you update that work.
4. Language: `language` = `vi` or `en` -> write the handoff in that language. `auto` -> use the language the user wrote in during this session. Keep code, paths and commands verbatim.
5. Write `file` (create or update) with these sections:
   - `# <Title>` and a metadata line: date/time, branch (`git branch --show-current`), `head`, working directory.
   - **Original goal** - the user's initial intent in their own terms, plus how it evolved.
   - **Decisions** - decision lines in the format above. New decisions get anchors (files + `head` from `resolve`). Keep the "why" and rejected alternatives; do not summarize them away.
   - **Constraints and rules** - instructions the user gave (style, forbidden actions, process rules).
   - **Status** - Done (one short line each) / In progress / Not started.
   - **Relevant files** - path plus one line on why it matters; mark files changed but uncommitted.
   - **Open issues** - unresolved problems, unanswered questions, assumptions not yet verified.
   - **Next steps** - ordered, concrete, each independently actionable.
   - **Gotchas** (optional) - failed attempts, commands that need special flags, flaky tests, environment quirks.
   - **Resume prompt** - a self-contained prompt in a fenced block that the user can paste into a new session: states the goal, tells the new session to run `node <cli> stale --file <file>` first, to read this file (and `sharedFile`), rely only on `[active]` decisions and re-verify any decision `stale` flags, names the first next step, and repeats the critical constraints.
6. Shared handoff: if anything here affects several parts or repos (cross-repo decisions, contracts between components, shared conventions), update `sharedFile` (create when `sharedExists` is false) using the same decision line format (`S<n>`, with `affects:` and anchors/head). Edit existing entries in place, mark replaced ones `[superseded]`, never duplicate a decision already recorded. Keep it short: only what is cross-cutting.
7. `node <cli> index [--dir <path>] --slug <slug> --title "<title>" --status <in-progress|done|blocked|superseded> --tags <a,b> --area <x>` updates INDEX.md (one row per handoff, updated in place; the anchor count is computed from the file). Use `done` when the work is finished and `superseded` when another handoff replaced it entirely.
8. Budget: run `node <cli> budget [--dir <path>]`. If it warns that a file is over `maxHandoffTokens` (an estimate), fold more resolved items and suggest the user run `node <cli> prune` (a dry run that only lists archive candidates; `--confirm` moves them to `archive/`, nothing is ever deleted).
9. Optional GitNexus: run `node <cli> gitnexus`. It re-indexes only when the user enabled it and GitNexus is detected; otherwise it prints `ran: false` - ignore silently.
10. Next session: if the hook message told you to open the next session, run `node <cli> finish [--dir <path>] --file <file>` and report its `decision` and `reason` to the user. Otherwise skip. `finish` always writes the resume prompt to `<slug>.resume.md` next to the handoff and prints `resumeFile` and `manualCommand`; when it cannot spawn safely it says so, so give the user that file path and command. The script enforces `maxChain` and loop protection; never bypass it.
   Always report from the `finish` JSON: `launcherFile` (a launcher script written next to every handoff; the user can double-click or run it to continue interactively), `logFile` (headless mode: where the background session's output goes), `resumeFile`, and `reason`. Say plainly that a headless session is NOT interactive and the user cannot see or answer it (read `logFile` to follow it), whereas `continueMode: terminal` opens an interactive terminal window. If nothing was spawned, give the user `launcherFile` or `manualCommand`.
11. Tell the user: the handoff path, the resume prompt, and a recommendation:
   - `/compact` when the task continues and recent details still matter;
   - `/clear` (then paste the resume prompt) when the task is finished, the topic changes, or context is nearly full.
   You cannot type `/compact` or `/clear` yourself.

## Continuing from a handoff

When you are the NEW session: first run `node <cli> stale --file <handoff file> [--dir <path>]`. Treat every decision it flags (`maybe-stale`) as "needs re-verification before relying on it": check the listed changed files against the decision. Decisions that are `unverifiable` have no anchor; use judgement. Rely only on `[active]` decisions; ignore `[superseded]`/`[rejected]` ones except for their one-line summaries; never read `archive/`. Anchors are only a hint: a decision can be stale without any anchor file changing.

## Rules

- Never put secrets, tokens or credentials in a handoff.
- Do not paste large code or logs; reference file paths and line numbers.
- One handoff per piece of work; `_shared.md` only for cross-cutting facts.
- Never delete handoff files; retiring means marking `[superseded]` or letting `prune` archive them.
