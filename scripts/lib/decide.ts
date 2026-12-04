// Pure hook decision logic: given usage + config + state, decide what (if anything) to tell Claude Code.
// Output text only ever contains percentages, token counts and file paths of this plugin; never conversation content.
import path from 'node:path';
import { contextWindowFor } from './config.ts';
import type { Config } from './config.ts';
import type { ChainInfo } from './chain.ts';
import { SAFE_ID } from './state.ts';
import type { State } from './state.ts';
import type { LatestUsage } from './usage.ts';

export interface HookInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  hook_event_name?: string;
  stop_hook_active?: boolean;
}

export interface Advice {
  action: 'compact' | 'clear';
  reason: string;
}

export function recommend(pct: number, config: Pick<Config, 'autoAt'>): Advice {
  if (pct >= config.autoAt) {
    return {
      action: 'clear',
      reason: 'context is nearly full; a compact summary at this size loses detail, so save a handoff and start a fresh session',
    };
  }
  return {
    action: 'compact',
    reason: 'you are mid-task and still need recent details; /compact keeps continuity (save a handoff first if the task is long-lived). Prefer /clear if the task is finished or the topic is changing',
  };
}

export interface Evaluation {
  output: Record<string, unknown> | null;
  fired?: 'remind' | 'auto';
  pct: number;
}

export function evaluate(o: {
  input: HookInput;
  config: Config;
  state: State;
  usage: LatestUsage;
  pluginRoot: string;
  chain: ChainInfo | null;
  now?: number;
}): Evaluation {
  const { input, config, state, usage } = o;
  const now = o.now ?? Date.now();
  const window = contextWindowFor(config, usage.model);
  const pct = Math.round((usage.tokens / window) * 1000) / 10;
  const sid = input.session_id;
  if (config.mode === 'off' || !sid || !SAFE_ID.test(sid)) return { output: null, pct };

  const sess = (state.sessions[sid] ??= { ts: now, fired: {} });
  sess.ts = now;
  sess.last = { pct, tokens: usage.tokens, ts: now };

  const stats = `${pct}% of the ${window.toLocaleString('en-US')}-token context window (${usage.tokens.toLocaleString('en-US')} tokens)`;
  const cli = `node "${path.join(o.pluginRoot, 'scripts', 'handoff.ts')}"`;
  const event = input.hook_event_name ?? 'Stop';

  // A reminder shown to the user at Stop is handed to Claude on the next prompt so it can suggest compact/clear itself.
  if (event === 'UserPromptSubmit' && sess.pending) {
    const text = sess.pending;
    delete sess.pending;
    return { pct, output: { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } } };
  }

  let fired: 'remind' | 'auto' | undefined;
  let message = '';
  if (config.mode === 'auto' && pct >= config.autoAt && !sess.fired.auto) {
    fired = 'auto';
    const depth = o.chain?.depth ?? 0;
    const limit = depth + 1 >= config.maxChain;
    message =
      `[session-handoff] Context is at ${stats}, at or above autoAt=${config.autoAt}%. ` +
      (event === 'PostToolUse'
        ? `This turn is long and context is filling up: finish your current step, then run the \`handoff\` skill NOW (scripts: ${cli}) to save the session memory. `
        : `Run the \`handoff\` skill NOW (scripts: ${cli}) to save the session memory before anything else. `) +
      (config.continue
        ? limit
          ? `Session ${depth + 1} of maxChain=${config.maxChain}: the chain limit is reached, so do NOT auto-continue; tell the user to continue manually with the resume prompt. `
          : `When the handoff is written, run \`${cli} finish --file <handoff file>\` to open the next session. `
        : 'When done, give the user the resume prompt and suggest /clear (then paste it) or /compact. ') +
      `Recommendation: ${recommend(pct, config).action}, because ${recommend(pct, config).reason}.`;
  } else if (pct >= config.remindAt && !sess.fired.remind && !(config.mode === 'auto' && sess.fired.auto)) {
    fired = 'remind';
    const adv = recommend(pct, config);
    message =
      `[session-handoff] Context is at ${stats} (remindAt=${config.remindAt}%). ` +
      `Suggested: /${adv.action}, because ${adv.reason}. ` +
      `Run the \`handoff\` skill first to save decisions and a resume prompt.`;
    if (event === 'Stop') {
      sess.pending = `${message} Claude: in your next reply, briefly tell the user which of /compact or /clear you recommend and why (one or two sentences), then continue with their request.`;
    }
  }
  if (!fired) return { output: null, pct };
  sess.fired[fired] = now;

  if (event === 'PostToolUse') {
    // PostToolUse cannot block: inject into Claude's context and tell the user too
    return { fired, pct, output: { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: message }, systemMessage: `session-handoff: context at ${pct}%` } };
  }
  if (event === 'UserPromptSubmit') {
    return { fired, pct, output: { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: message } } };
  }
  if (fired === 'auto') {
    // stop_hook_active means Claude is already continuing because of a Stop hook: never block twice in a row
    if (input.stop_hook_active) return { fired, pct, output: { systemMessage: message } };
    return { fired, pct, output: { decision: 'block', reason: message, systemMessage: `session-handoff: context at ${pct}%, saving handoff` } };
  }
  return { fired, pct, output: { systemMessage: message } };
}
