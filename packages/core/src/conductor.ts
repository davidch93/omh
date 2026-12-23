// The Conductor: the user's primary agent and the only writer. It runs on the user's model with the
// host's tools and rules, and gets OMH's short prompt after the host's own. OMH adds no tool, and
// takes away three ways to get work done that no gate sees: a subagent that writes, by permission,
// and an automation or another session, in a hook (invariants 1 and 2).
import { CAST, PROMPTS } from "@omh/assets";
import { ToolRefusal } from "./host/port";
import { AGENT, type ToolKind } from "./host/types";
import type { OmhModule } from "./runtime/module";

/** Where `conductor.md` names the Scouts by role: the subagent tool takes their host id. */
const SCOUT_PLACEHOLDER = "{{scout}}";

/** The kinds of call the Conductor may not make, and what it reads when it makes one. */
const REFUSALS: Partial<Record<ToolKind, string>> = {
  schedule:
    "OMH: the Conductor may not use automations, because an automation runs its command later, " +
    "where OMH cannot check it. Run the command now, or tell the user what to schedule.",
  session:
    "OMH: the Conductor may not start or prompt another session, because OMH cannot check the work " +
    "done there. Do the work in this session, or tell the user what to ask in the other one.",
};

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
      // The host also offers it `general`, which edits and pushes in a session of its own, where the
      // receipts and the ship guard, which watch the Conductor's calls, never look.
      permissions: { subagents: [AGENT.explore] },
    });
    // An automation's shell command reaches no tool hook when it runs, so a `git push` scheduled
    // that way would pass the ship guard, and no permission can be kept over a project's allow (#5,
    // #8). Another session can run `build`, which no gate watches, and OpenCode asks no permission
    // to start one. Both calls come from a Code Mode script, and do reach `onToolBefore`.
    await ctx.host.onToolBefore(async (call) => {
      const refusal = call.agent === AGENT.conductor ? REFUSALS[call.kind] : undefined;
      if (refusal) throw new ToolRefusal(refusal);
      return undefined;
    });
  },
};
