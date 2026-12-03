---
name: handoff
description: Use when a hook says the context window is filling up, or when the user asks to save session memory, hand off, or prepare to continue in a fresh session. Writes a structured handoff file, updates INDEX.md and the shared handoff, and produces a resume prompt.
---

# Handoff

Save everything a fresh session needs to continue this work without the conversation. Be factual: record what was actually said and decided, never invent.

## Scripts (never invent paths)

All paths come from the helper CLI. Locate it as `${CLAUDE_PLUGIN_ROOT}/scripts/handoff.ts`; if that variable is not expanded, use `../../scripts/handoff.ts` relative to this SKILL.md, or the path given in the hook message. Run with `node`.

## Steps

1. Pick a slug for this piece of work: lowercase `[a-z0-9._-]`, max 80 chars, e.g. `auth-refactor`. If the user already has a handoff for this work (check INDEX.md after step 2), reuse its slug and UPDATE the file instead of creating another.
2. Check the repo's CLAUDE.md (and the project's own conventions) for a handoff directory. If one is specified, pass it as `--dir <path>` to EVERY helper command below (`resolve`, `index`, `finish`); never invent a directory yourself. Then run `node <cli> resolve --slug <slug> [--dir <path>]` -> JSON with `file`, `dir`, `sharedFile`, `sharedExists`, `indexFile`, `language`, `gitignoreSuggestion`, `warnings`. Use exactly these paths.
   - The default location is the user's global folder (`~/.claude/session-handoff/<project>/`), outside any repo, so nothing needs ignoring. If `gitignoreSuggestion` is a string (repo-relative dir under `.claude/`): tell the user once that handoffs contain content derived from the conversation, and suggest adding that line to `.gitignore`. Do NOT edit `.gitignore` without asking.
   - If `warnings` is non-empty, mention them briefly.
3. Language: `language` = `vi` or `en` -> write the handoff in that language. `auto` -> use the language the user wrote in during this session. Keep code, paths and commands verbatim.
4. Write `file` (create or update) with these sections:
   - `# <Title>` and a metadata line: date/time, branch (`git branch --show-current`), working directory.
   - **Original goal** - the user's initial intent in their own terms, plus how it evolved.
   - **Decisions** - each decision with the reason and the alternatives rejected. Most important section; do not summarize away the "why".
   - **Constraints and rules** - instructions the user gave (style, forbidden actions, process rules).
   - **Status** - three lists: Done / In progress / Not started.
   - **Relevant files** - path plus one line on why it matters; mark files changed but uncommitted.
   - **Open issues** - unresolved problems, unanswered questions, assumptions not yet verified.
   - **Next steps** - ordered, concrete, each independently actionable.
   - **Gotchas** (optional) - failed attempts, commands that need special flags, flaky tests, environment quirks.
   - **Resume prompt** - a self-contained prompt in a fenced block that the user can paste into a new session: states the goal, tells the new session to read this file (and `sharedFile`), names the first next step, and repeats the critical constraints.
5. Shared handoff: if anything here affects several parts or repos (cross-repo decisions, contracts between components, shared conventions), update `sharedFile` (create when `sharedExists` is false). Edit existing entries in place; never duplicate a decision already recorded. Keep it short: only what is cross-cutting, each item with the date and the affected parts.
6. `node <cli> index [--dir <path>] --slug <slug> --title "<title>" --status <in-progress|done|blocked>` updates INDEX.md (one row per handoff, updated in place).
7. Optional GitNexus: run `node <cli> gitnexus`. It re-indexes only when the user enabled it and GitNexus is detected; otherwise it prints `ran: false` - ignore silently.
8. Next session: if the hook message told you to open the next session, run `node <cli> finish [--dir <path>] --file <file>` and report its `decision` and `reason` to the user. Otherwise skip. `finish` always writes the resume prompt to `<slug>.resume.md` next to the handoff and prints `resumeFile` and `manualCommand`; when it cannot spawn safely it says so, so give the user that file path and command. The script enforces `maxChain` and loop protection; never bypass it. The new session runs headless (`claude -p`, prompt via stdin) with no interaction.
   Always report from the `finish` JSON: `launcherFile` (a launcher script written next to every handoff; the user can double-click or run it to continue interactively), `logFile` (headless mode: where the background session's output goes), `resumeFile`, and `reason`. Say plainly that a headless session is NOT interactive and the user cannot see or answer it (read `logFile` to follow it), whereas `continueMode: terminal` opens an interactive terminal window. If nothing was spawned, give the user `launcherFile` or `manualCommand`.
9. Tell the user: the handoff path, the resume prompt, and a recommendation:
   - `/compact` when the task continues and recent details still matter;
   - `/clear` (then paste the resume prompt) when the task is finished, the topic changes, or context is nearly full.
   You cannot type `/compact` or `/clear` yourself.

## Rules

- Never put secrets, tokens or credentials in a handoff.
- Do not paste large code or logs; reference file paths and line numbers.
- One handoff per piece of work; `_shared.md` only for cross-cutting facts.
