// Refuses in `execute.before` what the rules on an agent deny and no permission check sees. That hook
// sees every call, also one that a Code Mode script makes.
import { ToolRefusal } from "@omh/core";
import type { ToolHooks } from "@opencode/plugin/promise/tool";
import type { Log } from "../debug";
import type { ShellArgs } from "../vocabulary";
import type { RefuseExit } from "./outside";
import { closes, LINE_REFUSAL, type LineRefusal, lineRefusal, type Rule } from "./rules";
import { commandsOf, namesIn } from "./shell-line";

type Call = ToolHooks["execute.before"];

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

interface UnseenDeps {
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
  log: Log;
}

/** Throws the `ToolRefusal`. `args` are the call's when it is a shell call. */
export type RefuseUnseen = (
  call: Call,
  args: ShellArgs | undefined,
  signal: AbortSignal
) => Promise<void>;

/**
 * Refuses what the rules on the call deny and no permission check sees. The host judges a tool by the
 * permission its registration names, such as `edit` for `write`, or else by its own name. It sends no
 * registration, `info`, for a tool it did not offer the agent.
 */
export function createUnseenCheck({
  rulesOn,
  allowlisted,
  refuseExit,
  log,
}: UnseenDeps): RefuseUnseen {
  /** Why an allowlisted agent may not run its shell call, or `undefined`. */
  const refusedLine = async (
    { sessionID, agent }: Call,
    { command, background, workdir }: ShellArgs,
    rules: readonly Rule[],
    signal: AbortSignal
  ): Promise<LineRefusal | undefined> => {
    if (background) return { message: BACKGROUND_REFUSAL, commands: namesIn(command) };
    const commands = commandsOf(command);
    if (!commands) return { message: LINE_REFUSAL, commands: namesIn(command) };
    return (
      lineRefusal(agent, commands, rules) ??
      (await refuseExit({ sessionID, agent }, { commands, workdir }, signal))
    );
  };

  return async (p, args, signal) => {
    const { sessionID: session, agent, tool } = p;
    const rules = rulesOn(session, agent);
    if (closes(rules, p.info?.options?.permission ?? tool)) {
      log("refused", { session, agent, tool });
      throw new ToolRefusal(toolRefusal(agent, tool, p.info !== undefined));
    }
    if (!args || !allowlisted(session, agent)) return;
    const refused = await refusedLine(p, args, rules, signal);
    if (!refused) return;
    // What a helper asks for and doesn't get, for the field to count. Never an argument.
    log("refused", { session, agent, tool, commands: refused.commands });
    throw new ToolRefusal(refused.message);
  };
}
