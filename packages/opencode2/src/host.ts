// `HostPort` on OpenCode 2.5.1. Every registration holds its host hooks only while it lives, so the
// plugin's stop leaves nothing behind and a reload starts with exactly one of each.
import { type HostPort, type Release, run } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import { z } from "zod";
import { createAgents } from "./agents";
import { createAsk } from "./ask";
import type { Log } from "./debug";
import { createEvents } from "./events";
import { putEntry, removeEntry } from "./experimental";
import { createHelpers, createLiveHelpers } from "./helpers";
import { createInbound } from "./hooks";
import { withHostSafety } from "./safety";
import { createSessions } from "./sessions";
import { both, once } from "./shared";

/** The goal plugin that ships with OpenCode, which OMH reads and never sets (#6). */
const GOAL_RPC = {
  id: "opencode.goal",
  methods: {
    get: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
      },
      output: {},
    },
  },
  events: {},
} as const;

const GoalSchema = z.object({ objective: z.string(), status: z.string() }).nullable();

/** What the user sees when a command's handler throws, rather than nothing at all. */
export function commandFailure(name: string): string {
  return `OMH: /${name} failed. With OMH_DEBUG=1, the debug log says why.`;
}

/** The message types after which the agent's last message is no longer a reply. */
const NOT_A_REPLY = new Set(["user", "synthetic"]);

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
    registerCommand: async (command, fn) => {
      const registration = await ctx.command.transform((editor) =>
        editor.add({
          name: command.name,
          description: command.description,
          execute: async (invocation) => {
            log("command", { session: invocation.sessionID, name: command.name });
            const failure = commandFailure(command.name);
            const reply = await withHostSafety(log, `/${command.name}`, failure, async () =>
              fn(await sessions.ref(invocation.sessionID), invocation.prompt.text.trim())
            );
            // The host's own `/goal` shows its status the same way: the TUI shows a command's
            // error to the user, and neither a turn nor an agent sees it.
            if (reply) throw new Error(reply);
          },
        })
      );
      return once(() => registration.dispose());
    },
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
    hasOpenQuestion: async (session) =>
      (await ctx.session.form.list({ sessionID: session.id })).length > 0,
    activeGoal: (session) =>
      withHostSafety(log, "activeGoal", undefined, async () => {
        const goal = GoalSchema.parse(await ctx.rpc(GOAL_RPC).get({ sessionID: session.id }));
        return goal?.status === "active" ? { text: goal.objective } : undefined;
      }),
    lastReply: async (session) => {
      const messages = await ctx.session.context({ sessionID: session.id });
      for (const message of messages.toReversed()) {
        if (NOT_A_REPLY.has(message.type)) return "";
        if (message.type !== "assistant") continue;
        return message.content
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("\n");
      }
      return "";
    },
  };
}
