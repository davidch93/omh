// The Conductor: the user's primary agent and the only writer. It runs on the user's model with the
// host's tools and rules, and gets OMH's short prompt after the host's own. OMH adds no tool, and
// takes away two ways to get work done that no gate sees: a subagent that writes, by permission, and
// an automation, in a hook (invariants 1 and 2).
import { CAST, PROMPTS } from "@omh/assets";
import { resolveCheck } from "./gate/check";
import { ToolRefusal } from "./host/port";
import { AGENT } from "./host/types";
import type { OmhModule } from "./runtime/module";

/** Where `conductor.md` names the Scouts by role: the subagent tool takes their host id. */
const SCOUT_PLACEHOLDER = "{{scout}}";
/**
 * Where it names the one command OMH runs as the check. A project may list several, and the
 * Conductor, which leaves this one to OMH, has to know which are still its own to run.
 */
const CHECK_PLACEHOLDER = "{{check}}";

/** What the Conductor reads when it calls an automation tool. */
const SCHEDULE_REFUSAL =
  "OMH: the Conductor may not use automations, because an automation runs its command later, " +
  "where OMH cannot check it. Run the command now, or tell the user what to schedule.";

export const conductor: OmhModule = {
  name: "conductor",
  register: async (ctx) => {
    // Read once: an agent's prompt is fixed until the next reload, and so is the prompt cache.
    const check = await resolveCheck(ctx.root, ctx.config);
    const named = check === undefined ? "none found" : `\`${check}\``;
    await ctx.host.registerAgent({
      id: AGENT.conductor,
      mode: "primary",
      prompt: PROMPTS.conductor
        .replaceAll(SCOUT_PLACEHOLDER, AGENT.explore)
        // A function, since `replaceAll` expands a `$&` or `$'` in a string, and a command may hold one.
        .replaceAll(CHECK_PLACEHOLDER, () => named),
      name: CAST.conductor.name,
      color: CAST.conductor.color,
      // The host also offers it `general`, which edits and pushes in a session of its own, where the
      // receipts and the ship guard, which watch the Conductor's calls, never look.
      permissions: { subagents: [AGENT.explore] },
    });
    // An automation's shell command reaches no tool hook when it runs, so a `git push` scheduled
    // that way would pass the ship guard, and no permission can be kept over a project's allow (#5,
    // #8). Its call from a Code Mode script does reach `onToolBefore`.
    await ctx.host.onToolBefore(async (call) => {
      if (call.kind === "schedule" && call.agent === AGENT.conductor) {
        throw new ToolRefusal(SCHEDULE_REFUSAL);
      }
      return undefined;
    });
  },
};
