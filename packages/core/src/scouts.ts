// Scouts: the host's own `explore` subagent, which the Conductor sends to read in parallel, narrowed
// to one report format, `READ_ONLY`, and `scout.model` when it is set. The transform holds wherever
// `explore` runs, in sessions with no quest too. The adapter keeps these rules over the project's, and
// refuses a Scout's background shell and its scripts, so no hook here checks a Scout's calls (#8).
import { CAST, PROMPTS } from "@omh/assets";
import { AGENT } from "./host/types";
import { READ_ONLY, withShell } from "./readonly";
import type { OmhModule } from "./runtime/module";

export const scouts: OmhModule = {
  name: "scouts",
  register: async (ctx) => {
    const { model } = ctx.config.scout;
    await ctx.host.transformAgent(AGENT.explore, (agent) => ({
      ...agent,
      ...(model ? { model } : {}),
      name: CAST.scout.name,
      color: CAST.scout.color,
      prompt: withShell(PROMPTS.scout),
      permissions: READ_ONLY,
    }));
  },
};
