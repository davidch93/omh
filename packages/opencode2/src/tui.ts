// The part of the plugin that OpenCode's terminal UI loads, beside the server's `index.ts`. It has two jobs:
// - It shows OMH's question in a session already open. Through 2.6.7 the host announces a plugin's form
//   without its location, and the TUI drops such an event (anomalyco/opencode#68534). Once every supported
//   release has the fix (anomalyco/opencode#68535), this job can go.
// - It shows what the Critic has spent (`tui-spent.ts`), which OpenCode's own `$` leaves out.
import type { OpenCodeEvent } from "@opencode/client";
import type { Plugin } from "@opencode/plugin/tui";
import { METADATA } from "./metadata";
import { drawCriticSpent } from "./tui-spent";

type Data = Plugin.Context["data"];
type FormCreated = Extract<OpenCodeEvent, { type: "form.created" }>;

export default {
  id: "omh",
  setup: async (context: Pick<Plugin.Context, "data" | "theme" | "ui">) => {
    const { data } = context;
    const held = [
      data.on("form.created", (event) => {
        // The question waits on the server either way, and a TUI started later shows it.
        void showForm(data, event).catch(() => {});
      }),
    ];
    // The TUI gives this module only to an installed package, so from a checkout the import fails. An import
    // at the top of the file would then take the question with it, and the user would wait for nothing.
    await import("@opentui/solid")
      .then((solid) => held.push(drawCriticSpent(context, solid)))
      .catch(() => {});
    return () => {
      for (const release of held) release();
    };
  },
} satisfies Plugin.Definition;

/** Has the TUI read the session's forms again when it dropped one of OMH's. */
async function showForm(data: Data, { location, data: { form } }: FormCreated): Promise<void> {
  if (location || form.metadata?.source !== METADATA.source) return;
  data.session.form.invalidate(form.sessionID);
  await data.session.form.sync(form.sessionID);
}
