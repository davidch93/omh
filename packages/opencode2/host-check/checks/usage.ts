// The usage reports, and the totals a prompt carries.
import { AGENT, type UsageUpdate, type UserPrompt } from "@omh/core";
import { type Check, expect } from "../check";
import { inactive, prompt, stopOf } from "../drive";
import type { Row } from "../probe";
import { shell } from "../replies";
import { rows } from "../seen";
import type { Env } from "../server";

export const USAGE: readonly Check[] = [
  {
    name: "onUsage: one report for each model request of a session, its title's included (#7, #59)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:usage", [
        shell("echo one"),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      await inactive(env, session);
      await lastReport(env, "check:usage", session, since);
      const sent = env.model.requests("check:usage").length;
      const reported = rows(env, "usage", session, since).length;
      expect(reported === sent, `${sent} requests gave ${reported} reports`);
    },
  },
  {
    name: "onUserPrompt: a prompt carries its session's totals, as the last report gave them (#59)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:spent", [
        shell("echo one"),
        { text: "done" },
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      await inactive(env, session);
      const last = await lastReport(env, "check:spent", session, since);
      const second = Date.now();
      await env.client.session.prompt({ sessionID: session, text: "check:spent again" });
      await stopOf(env, session, second);
      const [before, after] = rows(env, "prompt", session, since).map(
        (r) => (r.prompt as UserPrompt).spent
      );
      const said = JSON.stringify({ ...after, session: { id: session } });
      expect(before?.input === 0, `a new session had spent ${JSON.stringify(before)}`);
      expect(
        said === JSON.stringify(last.usage),
        `the prompt says ${said}, the last report ${JSON.stringify(last.usage)}`
      );
    },
  },
  {
    name: "onUsage: a Scout's report names the session that started it (#59)",
    run: async (env) => {
      const scout = { agent: AGENT.explore, description: "probe", prompt: "probe" };
      const { session, since } = await prompt(
        env,
        "check:scout-usage",
        [{ tools: [{ name: "subagent", args: scout }] }, { text: "done" }, { text: "done" }],
        AGENT.conductor
      );
      const parentOf = (r: Row) => (r.usage as UsageUpdate).session.parentID;
      await env.waitFor((r) => r.event === "usage" && parentOf(r) === session, since);
    },
  },
  {
    name: "onUsage: each session's totals only grow (#7)",
    // Reads the usage of every session that the checks before it in `CHECKS` ran.
    run: async (env) => {
      const totals = new Map<string, number>();
      for (const row of env.rows().filter((r) => r.event === "usage")) {
        const usage = row.usage as { input: number; cacheRead: number; output: number };
        const total = usage.input + usage.cacheRead + usage.output;
        const id = String(row.session);
        expect(total >= (totals.get(id) ?? 0), `session ${id}'s usage went down`);
        totals.set(id, total);
      }
      expect(totals.size > 0, "no usage was reported");
    },
  },
];

/**
 * The report of the session's latest request, which can follow the stop. The stub counts 10 prompt
 * tokens for each request it gets with `marker`.
 */
function lastReport(env: Env, marker: string, session: string, since: number): Promise<Row> {
  const input = 10 * env.model.requests(marker).length;
  const reported = (r: Row) => (r.usage as UsageUpdate).input === input;
  return env.waitFor((r) => r.event === "usage" && r.session === session && reported(r), since);
}
