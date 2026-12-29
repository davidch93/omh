// `onToolBefore` and `onToolAfter` on the host's `execute.before` and `execute.after` (#5). A call
// reaches both handlers in OMH's words, a `ToolRefusal` refuses it, and a shell call runs with the
// longest timeout a handler asks, and with `pipefail` when one asks and the shell has it, on the line
// a handler gives for it, if only one does. `onToolBefore` also gets a script's request to OpenCode's
// own API, on `permission.evaluate`, since the host runs no tool for it.
import { basename } from "node:path";
import {
  type HostPort,
  type Release,
  type ToolCall,
  type ToolChange,
  ToolChangeSchema,
  type ToolKind,
  ToolRefusal,
  ToolResultSchema,
} from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import type { ToolHooks } from "@opencode/plugin/promise/tool";
import type { Log } from "../debug";
import type { RefuseUnseen } from "../permissions/unseen";
import { both, released } from "../registrations";
import { remember } from "../remember";
import { withHostSafety, withRefusals } from "../safety";
import type { ShellEnvs } from "../shell-env";
import {
  answeredIn,
  callId,
  DEFAULT_SHELL_TIMEOUT_MS,
  inBackground,
  kindOf,
  requestKind,
  type ShellArgs,
  shellArgs,
  type ToolOutcome,
  toRequestCall,
  toToolCall,
  toToolResult,
} from "../vocabulary";
import { createHandlers, type HookDeps } from "./handlers";
import { createInFlight } from "./inflight";

type Before = ToolHooks["execute.before"];
type After = ToolHooks["execute.after"];

/** Calls read before they ran, kept for their result: past it, a result reads its call again. */
const CALLS_KEPT = 256;

/**
 * Put before a command whose pipeline must fail when any part of it does, and not only its last
 * command (docs/reference/host-facts.md). The host copies the hook's input back into the call.
 */
export const PIPEFAIL = "set -o pipefail; ";

/** The shells that take `set -o pipefail`. Under any other, `pipefail` changes nothing. */
const PIPEFAIL_SHELLS: ReadonlySet<string> = new Set(["bash", "zsh", "ksh"]);

/**
 * Whether `shell`, the user's login shell, takes `set -o pipefail`. The host's shell tool runs it,
 * except fish and nu, which it replaces with its own default (#5), so those never get the prefix.
 */
export function hasPipefail(shell: string | undefined): boolean {
  return shell !== undefined && PIPEFAIL_SHELLS.has(basename(shell));
}

export interface ToolHookDeps extends HookDeps {
  /** Refuses a call before any handler has it. */
  refuseUnseen: RefuseUnseen;
  /** The host's shell takes `set -o pipefail`. */
  pipefail: boolean;
  /** Told each shell line as the host will run it, and held with `execute.before` (#108). */
  shellLines: Pick<ShellEnvs, "hold" | "sent">;
}

export type ToolHooksPort = Pick<HostPort, "onToolBefore" | "onToolAfter"> & {
  /** What `onToolBefore` holds, held for a reason besides a handler: a helper, or an agent OMH names. */
  holdBefore(): Promise<Release>;
};

export function createToolHooks(
  host: Pick<Plugin.Context, "tool" | "permission">,
  deps: ToolHookDeps
): ToolHooksPort {
  const { sessions, validate, log } = deps;
  const calls = createInFlight(deps.listen);
  const unknownTools = new Set<string>();
  /**
   * Each call as `onToolBefore` read it, so its result reaches `onToolAfter` with the same call and
   * no host call: the session may have moved in between, by a parallel call in the same step. The
   * call keeps the agent's own command, without `PIPEFAIL` or a handler's line.
   */
  const ran = new Map<string, { call: ToolCall; pipefail: boolean }>();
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
    withRefusals(log, "tool.before", async () => {
      log("tool.before", { session: p.sessionID, tool: p.tool, call: callId(p.messageID, p.id) });
      const args = shellArgs(p);
      // Started first, so an interrupt reaches a permission request, and the handlers in any case.
      const { signal, end } = calls.start(p.sessionID);
      try {
        await deps.refuseUnseen(p, args, signal);
        if (before.size > 0) await applyHandlers(p, args, signal);
      } finally {
        end();
      }
      // The line with the handlers' changes, which the shell's `create.before` reads next.
      const line = args && shellArgs(p)?.command;
      if (line !== undefined) deps.shellLines.sent(p.sessionID, line);
    });

  /** A handler's refusal refuses the call. Any other throw is logged, and the call runs as it is. */
  const applyHandlers = (p: Before, args: ShellArgs | undefined, signal: AbortSignal) =>
    withRefusals(log, "tool.before", async () => {
      const call = await readCall(p);
      if (!call) return;
      const changes = await changesFor(call, signal);
      const pipefail = changeShell(p, args, changes, { pipefail: deps.pipefail, log });
      if (after.size > 0) remember(ran, ranKey(p), { call, pipefail }, CALLS_KEPT);
    });

  /** Each handler in turn, under a signal the session's interrupt aborts: the changes they ask. */
  const changesFor = async (call: ToolCall, signal: AbortSignal): Promise<ToolChange[]> => {
    const changes: ToolChange[] = [];
    for (const fn of before.list()) {
      // A `ToolRefusal` refuses the call; any other throw is logged, and changes nothing.
      const change = await withRefusals(log, "onToolBefore", async () => {
        const asked = await fn(call, signal);
        return asked && validate("tool change", ToolChangeSchema, asked);
      });
      if (change) changes.push(change);
    }
    return changes;
  };

  /** Why a handler refuses a script's request of `kind`, or `undefined`. */
  const refusedRequest = async (
    check: PermissionEvaluation,
    kind: ToolKind
  ): Promise<string | undefined> => {
    const { signal, end } = calls.start(check.sessionID);
    try {
      const facts = await sessions.facts(check.sessionID);
      const agent = check.agent ?? (await sessions.agentOf(facts));
      const call = toRequestCall(check, { kind, session: facts.ref, agent }, validate);
      if (call) await changesFor(call, signal);
      return undefined;
    } catch (error) {
      if (error instanceof ToolRefusal) return error.message;
      throw error;
    } finally {
      end();
    }
  };

  /** The script reads the message as its request's error. */
  const onRequest = (check: PermissionEvaluation) =>
    withHostSafety(log, "permission.evaluate", async () => {
      const kind = requestKind(check);
      if (kind === undefined || check.effect === "deny") return;
      const message = await refusedRequest(check, kind);
      if (message === undefined) return;
      check.effect = "deny";
      check.message = message;
    });

  const onAfter = (p: After) =>
    withHostSafety(log, "tool.after", async () => {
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
      const pipefail = seen?.pipefail ?? false;
      const answered = answeredIn(p, outcome, validate);
      const parsed = validate("tool result", ToolResultSchema, { ...result, answered, pipefail });
      const toolCall = seen?.call ?? (await readCall(p));
      if (parsed && toolCall) await after.each((fn) => fn(toolCall, parsed));
    });

  const before = createHandlers("onToolBefore", log, () =>
    both(calls.hold, () =>
      both(deps.shellLines.hold, () =>
        both(
          () => released(host.permission.hook("evaluate", onRequest)),
          () => released(host.tool.hook("execute.before", onBefore))
        )
      )
    )
  );
  const after = createHandlers("onToolAfter", log, () =>
    released(host.tool.hook("execute.after", onAfter))
  );
  return { onToolBefore: before.add, onToolAfter: after.add, holdBefore: before.hold };
}

/**
 * Applies the handlers' changes to a shell call's input, which the host runs as the hook leaves it,
 * and resolves to whether the call runs with `pipefail`. The shell reads `timeout` without a cap
 * (#5). A call sent to the background reports no exit code, so it is left alone. A change for
 * another tool is a bug in OMH, so it changes nothing.
 */
function changeShell(
  p: Before,
  args: ShellArgs | undefined,
  changes: readonly ToolChange[],
  shell: { pipefail: boolean; log: Log }
): boolean {
  if (changes.length === 0) return false;
  if (!args) {
    shell.log("error", { hook: "onToolBefore", error: `a shell change for ${p.tool}` });
    return false;
  }
  if (inBackground(args)) return false;
  const longest = Math.max(0, ...changes.map((change) => change.timeoutMs ?? 0));
  const raise = longest > (args.timeout || DEFAULT_SHELL_TIMEOUT_MS);
  const [command, ...others] = new Set(changes.flatMap((change) => change.command ?? []));
  // A handler that gave a line reads its run by `pipefail`, so with two the call runs as typed.
  if (others.length > 0) shell.log("error", { hook: "onToolBefore", error: "two lines to run" });
  const pipefail =
    others.length === 0 && shell.pipefail && changes.some((change) => change.pipefail);
  if (!raise && !pipefail) return false;
  p.input = {
    ...(p.input as object),
    ...(raise ? { timeout: longest } : {}),
    ...(pipefail ? { command: `${PIPEFAIL}${command ?? args.command}` } : {}),
  };
  return pipefail;
}
