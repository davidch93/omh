// `HostPort` on OpenCode 2.5.1. Every registration holds its host hooks only while it lives, so the
// plugin's stop leaves nothing behind and a reload starts with exactly one of each.
import { type HostPort, type Release, run } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import { createAgents } from "./agents";
import { createAsk } from "./ask";
import { createCommands } from "./commands";
import type { Log } from "./debug";
import { createEvents } from "./events";
import { putEntry, removeEntry } from "./experimental";
import { createHelpers, createLiveHelpers } from "./helpers";
import { createInbound } from "./hooks";
import { createQueries } from "./queries";
import { createSessions } from "./sessions";
import { both } from "./shared";

export function createOpenCodeHost(ctx: Plugin.Context, { log }: { log: Log }): HostPort {
  const listen = createEvents(ctx, log);
  const sessions = createSessions(ctx);
  const live = createLiveHelpers();
  const agents = createAgents(ctx, async (id) => (await sessions.facts(id)).rules, log);
  const hooks = createInbound(ctx, {
    sessions,
    listen,
    helpers: live,
    allowlisted: agents.allowlisted,
    log,
  });
  const createHelper = createHelpers(ctx, {
    live,
    sessions,
    listen,
    // A live helper needs `context` for its `submit`, and `execute.before` for its shell (#8).
    holdHooks: () => both(hooks.holdToolBefore, hooks.holdContext),
    log,
  });
  const ask = createAsk(ctx.session.form, listen);
  const queries = createQueries(ctx, log);
  /** An agent OMH names holds `execute.before` too, which refuses a background shell (#8). */
  const withToolBefore = (register: () => Promise<Release>) => both(hooks.holdToolBefore, register);

  return {
    onUserPrompt: hooks.onUserPrompt,
    onToolBefore: hooks.onToolBefore,
    onToolAfter: hooks.onToolAfter,
    onIdle: hooks.onIdle,
    onContext: hooks.onContext,
    onCompaction: hooks.onCompaction,
    onUsage: hooks.onUsage,
    registerCommand: createCommands(ctx, sessions, log),
    registerAgent: (agent) => withToolBefore(() => agents.register(agent)),
    transformAgent: (id, fn) => withToolBefore(() => agents.transform(id, fn)),
    postNotice: async (session, notice) => {
      await ctx.session.synthetic({
        sessionID: session.id,
        text: notice.text,
        description: notice.label,
        metadata: { source: "omh" },
      });
    },
    setPinned: (session, key, text) => putEntry(ctx.session, session.id, key, text),
    clearPinned: (session, key) => removeEntry(ctx.session, session.id, key),
    ask,
    interrupt: async (session) => {
      await ctx.session.interrupt({ sessionID: session.id });
    },
    createHelper,
    exec: async (command, { cwd, timeoutMs, signal }) => {
      // One stream, in the order the command wrote it: `run` keeps stdout and stderr apart.
      const result = await run(["sh", "-c", `exec 2>&1\n${command}`], { cwd, timeoutMs, signal });
      const output = result.stdout + result.stderr;
      return { exitCode: result.exitCode, output, ms: result.ms, timedOut: result.timedOut };
    },
    hasOpenQuestion: queries.hasOpenQuestion,
    activeGoal: queries.activeGoal,
    lastReply: queries.lastReply,
  };
}
