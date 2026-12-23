// `onToolBefore` and `onToolAfter` on the host's `execute.before` and `execute.after` (#5). A call
// reaches both handlers in OMH's words, a `ToolRefusal` refuses it, and a shell call runs with the
// longest timeout a handler asks, and with `pipefail` when one asks and the shell has it, on the line
// a handler gives for it, if only one does.
import { basename } from "node:path";
import {
  type HostPort,
  type Release,
  type ToolCall,
  type ToolChange,
  ToolChangeSchema,
  ToolRefusal,
  ToolResultSchema,
} from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { ToolHooks } from "@opencode/plugin/promise/tool";
import type { Log } from "../debug";
import type { RefuseExit } from "../outside";
import { closes, LINE_REFUSAL, type LineRefusal, lineRefusal, type Rule } from "../rules";
import { withHostSafety, withRefusals } from "../safety";
import { both, released, remember } from "../shared";
import type { ShellEnvs } from "../shell-env";
import { commandsOf, namesIn } from "../shell-line";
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

/**
 * Put before a command whose pipeline must report the first failure, not its last command's exit
 * code (#5, section 3). The host copies the hook's input back into the call.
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

/** What the agent reads when OMH refuses to send its shell to the background. */
export const BACKGROUND_REFUSAL =
  "OMH: this agent may not leave a shell running in the background. Run it in the foreground.";

/**
 * What an agent reads when the rules on it close a tool. One the host never offered it may be a slip,
 * such as `Read`, and "may not use Read" would tell a Scout that it may not read.
 */
export const toolRefusal = (agent: string, tool: string, offered = true) =>
  offered
    ? `OMH: the ${agent} agent may not use ${tool}.`
    : `OMH: the ${agent} agent has no tool named ${tool}. Use one from its tool list.`;

export interface ToolHookDeps extends HookDeps {
  /**
   * The rules that hold the call. No permission sees a Code Mode script, nor some of the tools only
   * it can call, such as one that starts a session on any agent. The hook sees each, so it refuses
   * every call to a tool the rules close (#55).
   */
  rulesOn(session: string, agent: string): readonly Rule[];
  /**
   * Whether they give the shell as an allowlist. There the hook refuses what no permission sees:
   * `background` (#8), what a line does besides its commands (#82), and a path outside the project
   * that the user's rules don't allow (#134).
   */
  allowlisted(session: string, agent: string): boolean;
  refuseExit: RefuseExit;
  /** The host's shell takes `set -o pipefail`. */
  pipefail: boolean;
  /** Told each shell line as the host will run it, and held with `execute.before` (#108). */
  shellLines: Pick<ShellEnvs, "hold" | "sent">;
}

export type ToolHooksPort = Pick<HostPort, "onToolBefore" | "onToolAfter"> & {
  /** `execute.before`, held for a reason besides a handler: a helper, or an agent OMH names. */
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

  /**
   * Refuses what the rules on the call deny and no permission check sees. The host judges a tool by the
   * permission its registration names, such as `edit` for `write`, or else by its own name. It sends no
   * registration, `info`, for a tool it did not offer the agent.
   */
  const refuseUnseen = async (p: Before, args: ShellArgs | undefined, signal: AbortSignal) => {
    const { sessionID: session, agent, tool } = p;
    const rules = deps.rulesOn(session, agent);
    if (closes(rules, p.info?.options?.permission ?? tool)) {
      log("refused", { session, agent, tool });
      throw new ToolRefusal(toolRefusal(agent, tool, p.info !== undefined));
    }
    if (!args || !deps.allowlisted(session, agent)) return;
    const refused = await refusedLine(p, args, rules, signal);
    if (!refused) return;
    // What a helper asks for and doesn't get, for the field to count. Never an argument.
    log("refused", { session, agent, tool, commands: refused.commands });
    throw new ToolRefusal(refused.message);
  };

  /** Why an allowlisted agent may not run its shell call, or `undefined`. */
  const refusedLine = async (
    { sessionID, agent }: Before,
    { command, background, workdir }: ShellArgs,
    rules: readonly Rule[],
    signal: AbortSignal
  ): Promise<LineRefusal | undefined> => {
    if (background) return { message: BACKGROUND_REFUSAL, commands: namesIn(command) };
    const commands = commandsOf(command);
    if (!commands) return { message: LINE_REFUSAL, commands: namesIn(command) };
    return (
      lineRefusal(agent, commands, rules) ??
      (await deps.refuseExit({ sessionID, agent }, { commands, workdir }, signal))
    );
  };

  const onBefore = (p: Before) =>
    withRefusals(log, "tool.before", undefined, async () => {
      log("tool.before", { session: p.sessionID, tool: p.tool, call: callId(p.messageID, p.id) });
      const args = shellArgs(p);
      // Started first, so an interrupt reaches a permission request, and the handlers in any case.
      const { signal, end } = calls.start(p.sessionID);
      try {
        await refuseUnseen(p, args, signal);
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
    withRefusals(log, "tool.before", undefined, async () => {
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
      const change = await withRefusals(log, "onToolBefore", undefined, async () => {
        const asked = await fn(call, signal);
        return asked && validate("tool change", ToolChangeSchema, asked);
      });
      if (change) changes.push(change);
    }
    return changes;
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
      const pipefail = seen?.pipefail ?? false;
      const parsed = validate("tool result", ToolResultSchema, { ...result, pipefail });
      const toolCall = seen?.call ?? (await readCall(p));
      if (parsed && toolCall) await after.each((fn) => fn(toolCall, parsed));
    });

  const before = createHandlers("onToolBefore", log, () =>
    both(calls.hold, () =>
      both(deps.shellLines.hold, () => released(host.tool.hook("execute.before", onBefore)))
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
  if (args.background) return false;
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
