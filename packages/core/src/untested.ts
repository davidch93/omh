// Says once in each session that OMH wasn't tested on the host's release, so that the user doesn't take
// its silence for a pass (#221). Only the adapter knows its releases: on a tested one, `start` leaves
// this module out.
import { AGENT } from "./host/types";
import type { OmhModule } from "./runtime/module";

/**
 * It remembers the sessions until the plugin stops, so one that goes on after a reload hears it again.
 * The notice isn't `quiet`: the session's next notice would replace it before the user saw it.
 */
export const untestedRelease = (release: string): OmhModule => ({
  name: "untested",
  register: async ({ host }) => {
    const told = new Set<string>();
    await host.onUserPrompt(async ({ session, agent }) => {
      const gated = agent === AGENT.conductor && session.parentID === undefined;
      if (!gated || told.has(session.id)) return;
      told.add(session.id);
      await host.postNotice(session, {
        withPrompt: true,
        label: `OMH ! not tested on OpenCode ${release}, so a push may go out unchecked. To upgrade OMH: opencode plugin update`,
        text: `OMH has not been tested on OpenCode ${release}, so it may miss a push. Go on with the task.`,
      });
    });
  },
});
