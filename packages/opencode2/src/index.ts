// The plugin entry that OpenCode's server loads, and the one reader of the environment (rule 5).
import { homedir } from "node:os";
import { start } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import { openDebugLog, silent } from "./debug";
import { createOpenCodeHost } from "./host";
import { supportOf } from "./version";

/**
 * The plugin OpenCode 2 loads. The host calls `setup` once per project location, and again on
 * every reload, after running the cleanup the previous `setup` returned. `@opencode/plugin` is
 * imported for its types only: the host provides it, and refuses a plugin-local copy. On a release
 * that OMH refuses, `setup` throws, so OpenCode lists OMH as failed with the reason.
 */
export default {
  id: "omh",
  setup: async (context: Plugin.Context) => {
    const release = context.app.version;
    const support = supportOf(release);
    if (support.kind === "refused") throw new Error(support.reason);
    // One host process serves every location, so its working directory is not this one's.
    const directory = context.location.directory;
    const log = process.env.OMH_DEBUG === "1" ? await openDebugLog(directory) : silent;
    // The shell the host's shell tool runs, so a check piped into `tail` can run with `pipefail`,
    // and the `AI_AGENT` it passes on to a command, which OMH's own run of the check passes on too.
    const { SHELL: shell, AI_AGENT: aiAgent } = process.env;
    const host = createOpenCodeHost(context, { log, shell, aiAgent, home: homedir() });
    const untested = support.kind === "untested" ? release : undefined;
    return start(host, { options: context.options, directory, untested });
  },
} satisfies Plugin.Plugin;
