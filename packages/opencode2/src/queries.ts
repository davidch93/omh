// What OMH asks of a session when it needs to know, never cached: an open question, the goal, the
// agent's last reply.
import type { HostPort } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import { z } from "zod";
import type { Log } from "./debug";
import { withHostSafety } from "./safety";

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

/** The message types after which the agent's last message is no longer a reply. */
const NOT_A_REPLY = new Set(["user", "synthetic"]);

export function createQueries(
  host: Pick<Plugin.Context, "session" | "rpc">,
  log: Log
): Pick<HostPort, "hasOpenQuestion" | "activeGoal" | "lastReply"> {
  return {
    hasOpenQuestion: async (session) =>
      (await host.session.form.list({ sessionID: session.id })).length > 0,
    activeGoal: (session) =>
      withHostSafety(log, "activeGoal", undefined, async () => {
        const goal = GoalSchema.parse(await host.rpc(GOAL_RPC).get({ sessionID: session.id }));
        return goal?.status === "active" ? { text: goal.objective } : undefined;
      }),
    lastReply: async (session) => {
      const messages = await host.session.context({ sessionID: session.id });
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
