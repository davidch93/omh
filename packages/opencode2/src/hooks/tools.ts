// `onToolBefore` and `onToolAfter` on the host's `execute.before` and `execute.after` (#5). A call
// reaches both handlers in OMH's words, a `ToolRefusal` refuses it, and a shell call runs with the
// longest timeout a handler asks.
import {
  type HostPort,
  type Release,
  type ToolCall,
  ToolChangeSchema,
  ToolRefusal,
  ToolResultSchema,
} from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { ToolHooks } from "@opencode/plugin/promise/tool";
import type { Log } from "../debug";
import { withHostSafety, withRefusals } from "../safety";
import { both, released, remember } from "../shared";
import {
  callId,
  DEFAULT_SHELL_TIMEOUT_MS,
  kindOf,
  type ShellArgs,
  shellArgs,
  type ToolOutcome,
  toToolCall,
  toToolResult,
} from "../vocabulary";
import { createHandlers, type HookDeps } from "./handlers";
import { createInFlight } from "./inflight";

type Before = ToolHooks["execute.before"];
type After = ToolHooks["execute.after"];

/** Calls read before they ran, kept for their result: past it, a result reads its call again. */
const CALLS_KEPT = 256;

/** What the agent reads when OMH refuses to send its shell to the background. */
export const BACKGROUND_REFUSAL =
  "OMH: this agent may not leave a shell running in the background. Run it in the foreground.";

export interface ToolHookDeps extends HookDeps {
  /** No permission sees `background`, so the hook refuses it where an allowlist holds (#8). */
  refusesBackground(session: string, agent: string): boolean;
}

export type ToolHooksPort = Pick<HostPort, "onToolBefore" | "onToolAfter"> & {
  /** `execute.before`, held for a reason besides a handler: a helper or an allowlisted agent. */
  holdBefore(): Promise<Release>;
};

export function createToolHooks(
  host: Pick<Plugin.Context, "tool">,
  deps: ToolHookDeps
): ToolHooksPort {
  const { sessions, validate, log } = deps;
  const calls = createInFlight(deps.listen);
  const unknownTools = new Set<string>();
  /**
   * Each call as `onToolBefore` read it, so its result reaches `onToolAfter` with the same call and
   * no host call: the session may have moved in between, by a parallel call in the same step.
   */
  const ran = new Map<string, ToolCall>();
  const ranKey = (p: Before | After) => `${p.sessionID} ${callId(p.messageID, p.id)}`;

  const readCall = async (p: Before | After) => {
    const { kind, known } = kindOf(p.tool);
    if (!known && !unknownTools.has(p.tool)) {
      unknownTools.add(p.tool);
      log("unknown tool", { tool: p.tool, kind });
    }
    const facts = await sessions.facts(p.sessionID);
    return toToolCall(p, facts.ref, facts.directory, validate);
  };

  const onBefore = (p: Before) =>
    withRefusals(log, "tool.before", undefined, async () => {
      log("tool.before", { session: p.sessionID, tool: p.tool, call: callId(p.messageID, p.id) });
      const args = shellArgs(p);
      if (args?.background && deps.refusesBackground(p.sessionID, p.agent)) {
        throw new ToolRefusal(BACKGROUND_REFUSAL);
      }
      if (before.size === 0) return;
      // Started before the call is read, so an interrupt during the read still reaches the handlers.
      const { signal, end } = calls.start(p.sessionID);
      try {
        const call = await readCall(p);
        if (!call) return;
        raiseTimeout(p, args, await timeoutsFor(call, signal), log);
        if (after.size > 0) remember(ran, ranKey(p), call, CALLS_KEPT);
      } finally {
        end();
      }
    });

  /** Each handler in turn, under a signal the session's interrupt aborts: the timeouts they ask. */
  const timeoutsFor = async (call: ToolCall, signal: AbortSignal): Promise<number[]> => {
    const timeouts: number[] = [];
    for (const fn of before.list()) {
      // A `ToolRefusal` refuses the call; any other throw is logged, and changes nothing.
      const change = await withRefusals(log, "onToolBefore", undefined, async () => {
        const asked = await fn(call, signal);
        return asked && validate("tool change", ToolChangeSchema, asked);
      });
      if (change) timeouts.push(change.timeoutMs);
    }
    return timeouts;
  };

  const onAfter = (p: After) =>
    withHostSafety(log, "tool.after", undefined, async () => {
      const outcome: ToolOutcome =
        p.status === "completed"
          ? { status: p.status, result: p.result }
          : { status: p.status, error: p.error };
      const result = toToolResult(kindOf(p.tool).kind, outcome, validate);
      const call = callId(p.messageID, p.id);
      log("tool.after", { session: p.sessionID, tool: p.tool, call, exitCode: result?.exitCode });
      const key = ranKey(p);
      const seen = ran.get(key);
      ran.delete(key);
      if (after.size === 0 || !result) return;
      const parsed = validate("tool result", ToolResultSchema, result);
      const toolCall = seen ?? (await readCall(p));
      if (parsed && toolCall) await after.each((fn) => fn(toolCall, parsed));
    });

  const before = createHandlers("onToolBefore", log, () =>
    both(calls.hold, () => released(host.tool.hook("execute.before", onBefore)))
  );
  const after = createHandlers("onToolAfter", log, () =>
    released(host.tool.hook("execute.after", onAfter))
  );
  return { onToolBefore: before.add, onToolAfter: after.add, holdBefore: before.hold };
}

/**
 * The host runs the input the hook leaves, and its shell reads `timeout` without a cap (#5). A
 * timeout for another tool is a bug in OMH, so it changes nothing.
 */
function raiseTimeout(
  p: Before,
  args: ShellArgs | undefined,
  timeouts: readonly number[],
  log: Log
): void {
  if (timeouts.length === 0) return;
  if (!args) {
    log("error", { hook: "onToolBefore", error: `a timeout for ${p.tool}` });
    return;
  }
  const longest = Math.max(...timeouts);
  if (args.background || longest <= (args.timeout || DEFAULT_SHELL_TIMEOUT_MS)) return;
  p.input = { ...(p.input as object), timeout: longest };
}
