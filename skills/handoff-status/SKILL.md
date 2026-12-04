---
name: handoff-status
description: Use when the user asks how full the context window is, what the session-handoff thresholds are, or which handoff configuration is in effect.
---

# Handoff status

1. Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/handoff.ts status` (if the variable is not expanded, use `../../scripts/handoff.ts` relative to this SKILL.md).
2. Report from the JSON only:
   - `usage.percent` of `usage.window` tokens (`usage.tokens`, `usage.model`); if `usage` is null say the transcript could not be read.
   - Effective config (`config`), where it came from (`configSources`; empty means defaults), and any `warnings`.
   - Where handoffs are written (`resolved.dir`, `resolved.sharedFile`).
3. Note that the transcript is the newest one for this directory, so with several sessions open the number may belong to another one.
   If `latestSnapshot` is a path, mention it too: a mechanical facts-only snapshot (branch, HEAD, changed file names) written before a compact or session end when no recent handoff existed; it is not a full handoff.
   If `latestLog` is a path, mention it: it is the output log of the newest headless continuation session (it may contain conversation-derived content).
4. If the percentage is at or above `remindAt`, suggest running the `handoff` skill.
