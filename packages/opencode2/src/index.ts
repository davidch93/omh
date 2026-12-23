import { homedir } from "node:os";
import { start } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import { observeHooks, openDebugLog, silent } from "./debug";
import { createOpenCodeHost } from "./host";
import { hostRefusal } from "./version";

/**
 * The plugin OpenCode 2 loads. The host calls `setup` once per project location, and again on
 * every reload, after running the cleanup the previous `setup` returned. `@opencode/plugin` is
 * imported for its types only: the host provides it, and refuses a plugin-local copy. On a release
 * outside the supported range `setup` throws, so OpenCode lists OMH as failed with the reason.
 */
export default {
  id: "omh",
  setup: async (context: Plugin.Context) => {
    const refusal = hostRefusal(context.app.version);
    if (refusal) throw new Error(refusal);
    // One host process serves every location, so its working directory is not this one's.
    const directory = context.location.directory;
    const log = process.env.OMH_DEBUG === "1" ? await openDebugLog(directory) : silent;
    // The shell the host's shell tool runs, so a check piped into `tail` can run with `pipefail`,
    // and the `AI_AGENT` it passes on to a command, which OMH's own run of the check passes on too.
    const { SHELL: shell, AI_AGENT: aiAgent } = process.env;
    const host = createOpenCodeHost(context, { log, shell, aiAgent, home: homedir() });
    const stop = await start(host, { options: context.options, directory });
    // Outside a git repo the log is silent and OMH registers nothing, debug mode included.
    return log === silent ? stop : observeHooks(host, stop);
  },
} satisfies Plugin.Plugin;
