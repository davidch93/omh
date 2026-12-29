// The Conductor: the user's primary agent, and the only one that ships. It runs on the user's model
// with the host's tools and rules, and gets OMH's short prompt after the host's own. OMH adds no tool,
// and takes away three things: the host's `general` subagent, by permission, and a command set to run
// later or another session, in a hook, since no gate sees the work done there (invariants 1 and 2).
// That hook holds for its subagents too (#152).
import { CAST, PROMPTS } from "@omh/assets";
import { type HostPort, ToolRefusal } from "./host/port";
import { AGENT, type SessionRef, type ToolKind } from "./host/types";
import type { OmhModule } from "./runtime/module";

/** Where `conductor.md` names the Scouts by role: the subagent tool takes their host id. */
const SCOUT_PLACEHOLDER = "{{scout}}";

/** Who reads a refusal, and what it does with work that it may not do. */
interface Reader {
  name: string;
  passOn: string;
}
const CONDUCTOR: Reader = { name: "the Conductor", passOn: "tell the user" };
const SUBAGENT: Reader = { name: "a subagent", passOn: "say in your report" };

/** The kinds of call that neither the Conductor nor a subagent of its may make, and why. */
const REFUSALS: Partial<Record<ToolKind, (reader: Reader) => string>> = {
  schedule: ({ name, passOn }) =>
    `OMH: ${name} may not use automations or change a project's setup script, because both run a ` +
    `command later, where OMH cannot check it. Run the command now, or ${passOn} what to set up.`,
  session: ({ name, passOn }) =>
    `OMH: ${name} may not start or prompt another session, because OMH cannot check the work done ` +
    `there. Do the work in this session, or ${passOn} what to ask in the other one.`,
};

/**
 * Whether the session is a subagent's below the Conductor, however deep. One that the host can't
 * place counts too, since what has left the machine can't be taken back.
 */
export async function isUnderConductor(
  host: Pick<HostPort, "topAgent">,
  session: SessionRef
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
    // An automation's shell command reaches no tool hook when it runs, nor does a project's setup
    // script, so a `git push` set up that way would pass the ship guard. Another session can run `build`, which no gate watches, and
    // so can this one once a script switches it. Not every release has a permission for these calls
    // that a rule could refuse (#5, #8). All come from a Code Mode script, and reach `onToolBefore`.
    await ctx.host.onToolBefore(async (call) => {
      const refusal = REFUSALS[call.kind];
      if (refusal === undefined) return undefined;
      if (call.agent === AGENT.conductor) throw new ToolRefusal(refusal(CONDUCTOR));
      if (await isUnderConductor(ctx.host, call.session)) throw new ToolRefusal(refusal(SUBAGENT));
      return undefined;
    });
  },
};
