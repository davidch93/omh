// The Conductor: the user's primary agent, and the only one that ships. It runs on the user's model
// with the host's tools and rules, and gets OMH's short prompt after the host's own. OMH adds no tool,
// and takes away three things: the host's `general` subagent, by permission, and an automation or
// another session, in a hook, since no gate sees the work done there (invariants 1 and 2). That hook
// holds for its subagents too (#152).
import { CAST, PROMPTS } from "@omh/assets";
import { type HostPort, ToolRefusal } from "./host/port";
import { AGENT, type ToolCall, type ToolKind } from "./host/types";
import type { OmhModule } from "./runtime/module";

/** Where `conductor.md` names the Scouts by role: the subagent tool takes their host id. */
const SCOUT_PLACEHOLDER = "{{scout}}";

/** The kinds of call that neither the Conductor nor a subagent of its may make, and what each reads. */
const REFUSALS: Partial<Record<ToolKind, { conductor: string; subagent: string }>> = {
  schedule: {
    conductor:
      "OMH: the Conductor may not use automations, because an automation runs its command later, " +
      "where OMH cannot check it. Run the command now, or tell the user what to schedule.",
    subagent:
      "OMH: a subagent may not use automations, because an automation runs its command later, " +
      "where OMH cannot check it. Run the command now, or say in your report what to schedule.",
  },
  session: {
    conductor:
      "OMH: the Conductor may not start or prompt another session, because OMH cannot check the work " +
      "done there. Do the work in this session, or tell the user what to ask in the other one.",
    subagent:
      "OMH: a subagent may not start or prompt another session, because OMH cannot check the work " +
      "done there. Do the work in this session, or say in your report what to ask in the other one.",
  },
};

/**
 * Whether the call is by a subagent of the Conductor's, however deep. One that the host can't place
 * counts too, since what has left the machine can't be taken back.
 */
export async function isUnderConductor(
  host: Pick<HostPort, "topAgent">,
  { session }: ToolCall
): Promise<boolean> {
  if (session.parentID === undefined) return false;
  const top = await host.topAgent(session);
  return top === undefined || top === AGENT.conductor;
}

export const conductor: OmhModule = {
  name: "conductor",
  register: async (ctx) => {
    await ctx.host.registerAgent({
      id: AGENT.conductor,
      mode: "primary",
      // No gate watches the host's own default, `build`, so a user who picks no agent gets this one.
      default: true,
      prompt: PROMPTS.conductor.replaceAll(SCOUT_PLACEHOLDER, AGENT.explore),
      name: CAST.conductor.name,
      color: CAST.conductor.color,
      // The user's own subagents are there because the user wants them used. Nobody asked for
      // `general`: a model picks it by itself, to have others write in parallel.
      permissions: { subagents: { deny: [AGENT.general] } },
    });
    // An automation's shell command reaches no tool hook when it runs, so a `git push` scheduled
    // that way would pass the ship guard, and no permission can be kept over a project's allow (#5,
    // #8). Another session can run `build`, which no gate watches, and OpenCode asks no permission
    // to start one. Both calls come from a Code Mode script, and do reach `onToolBefore`.
    await ctx.host.onToolBefore(async (call) => {
      const refusal = REFUSALS[call.kind];
      if (refusal === undefined) return undefined;
      if (call.agent === AGENT.conductor) throw new ToolRefusal(refusal.conductor);
      if (await isUnderConductor(ctx.host, call)) throw new ToolRefusal(refusal.subagent);
      return undefined;
    });
  },
};
