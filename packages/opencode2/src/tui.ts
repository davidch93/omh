// The part of the plugin that OpenCode's terminal UI loads, beside the server's `index.ts`. Through
// 2.6.7 the host announces a plugin's form without its location, and the TUI drops such an event, so
// OMH's question would never show in a session already open (anomalyco/opencode#68534). The fix is
// merged for the release after it, and once every supported release has it, this file can go.
import type { OpenCodeEvent } from "@opencode/client";
import type { Plugin } from "@opencode/plugin/tui";
import { METADATA } from "./metadata";

type Data = Plugin.Context["data"];
type FormCreated = Extract<OpenCodeEvent, { type: "form.created" }>;

export default {
  id: "omh",
  setup: ({ data }: Pick<Plugin.Context, "data">) =>
    data.on("form.created", (event) => {
      // The question waits on the server either way, and a TUI started later shows it.
      void showForm(data, event).catch(() => {});
    }),
} satisfies Plugin.Definition;

/** Has the TUI read the session's forms again when it dropped one of OMH's. */
async function showForm(data: Data, { location, data: { form } }: FormCreated): Promise<void> {
  if (location || form.metadata?.source !== METADATA.source) return;
  data.session.form.invalidate(form.sessionID);
  await data.session.form.sync(form.sessionID);
}
