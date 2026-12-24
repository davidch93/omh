// What OMH asks of a session each time it needs to know: an open question, the goal, and the agent it
// works for. No answer is cached.
import type { HostPort } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import { z } from "zod";
import type { Log } from "../debug";
import { withHostSafety } from "../safety";
import type { Sessions } from "./sessions";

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

export function createQueries(
  host: Pick<Plugin.Context, "session" | "rpc">,
  sessions: Pick<Sessions, "topAgent">,
  log: Log
): Pick<HostPort, "hasOpenQuestion" | "activeGoal" | "topAgent"> {
  return {
    hasOpenQuestion: async (session) =>
      (await host.session.form.list({ sessionID: session.id })).length > 0,
    activeGoal: (session) =>
      withHostSafety(log, "activeGoal", undefined, async () => {
        const goal = GoalSchema.parse(await host.rpc(GOAL_RPC).get({ sessionID: session.id }));
        return goal?.status === "active" ? { text: goal.objective } : undefined;
      }),
    topAgent: (session) =>
      withHostSafety(log, "topAgent", undefined, () => sessions.topAgent(session)),
  };
}
