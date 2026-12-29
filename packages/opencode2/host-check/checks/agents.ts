// The agents OMH registers, and which one a session runs.
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { AGENT } from "@omh/core";
import { BACKGROUND_REFUSAL } from "../../src/permissions/unseen";
import { type Check, expect } from "../check";
import { inactive, prompt, stopOf, until } from "../drive";
import type { Request } from "../model";
import { PROBE } from "../probe";
import { checks, TOUCH, TOUCHED } from "../projects";
import { adds, shell } from "../replies";
import { callOf, firstWithTools, isFrom, rows, toolOutputs, withTools } from "../seen";
import { ALLOW_ALL, type Env } from "../server";

export const AGENTS: readonly Check[] = [
  {
    name: "registerAgent, transformAgent: OMH's rules hold over a project that allows all (#8, #9)",
    run: async (env) => {
      const listed = await env.client.agent.list({ location: { directory: env.project } });
      const agents = listed.data.map(
        (a) => a as { id: string; name?: string; color?: string; hidden?: boolean }
      );
      const conductor = agents.find((a) => a.id === AGENT.conductor);
      expect(
        conductor?.name === PROBE.conductorName,
        `the conductor is listed as ${conductor?.name}`
      );
      expect(
        conductor?.color === PROBE.conductorColor,
        `the conductor's colour is ${conductor?.color}`
      );
      const scout = agents.find((a) => a.id === AGENT.explore);
      expect(scout?.name === PROBE.scoutName, `explore is named ${scout?.name}`);
      // The pickers and the subagent tool skip a hidden agent (#8).
      const critic = agents.find((a) => a.id === AGENT.critic);
      expect(critic?.hidden === true, "the internal critic is not hidden");

      const server = isFrom(env, [2, 7, 0]);
      const { session, since } = await prompt(
        env,
        "check:rules",
        [
          shell("touch probe-written.txt"),
          shell("echo probe-allowed"),
          shell("echo probe-bg", { background: true }),
          // Before 2.7.0 the shell doesn't know `persistent`, and runs the line as any other.
          ...(server ? [shell("echo probe-server", { persistent: true })] : []),
          { text: "done" },
        ],
        AGENT.conductor
      );
      await stopOf(env, session, since);
      expect(
        !existsSync(join(env.project, "probe-written.txt")),
        "the conductor ran a command its allowlist refuses"
      );
      const outputs = toolOutputs(env.model.requests("check:rules"));
      expect(
        outputs.some((o) => o.includes("may not run touch probe-written.txt")),
        "the agent never read the deny"
      );
      const allowed = rows(env, "toolAfter", session, since).find((r) =>
        String(callOf(r).command).includes("probe-allowed")
      );
      expect(
        (allowed?.result as { exitCode?: unknown })?.exitCode === 0,
        "the allowed command did not run"
      );
      const left = toolOutputs(withTools(env, "check:rules").slice(-1)).slice(2);
      expect(
        left.length === (server ? 2 : 1) && left.every((o) => o.includes(BACKGROUND_REFUSAL)),
        `what the agent left in the background read ${left.join(" | ")}`
      );
    },
  },
  {
    name: "registerAgent: an agent's prompt comes after the host's own prompt, which stays, and never names the agent's display name (#23)",
    run: async (env) => {
      const host = await prompt(env, "check:prompt-host", [{ text: "done" }]);
      await stopOf(env, host.session, host.since);
      const own = await prompt(env, "check:prompt-own", [{ text: "done" }], AGENT.conductor);
      await stopOf(env, own.session, own.since);
      const hostRequest = firstWithTools(env, "check:prompt-host");
      const ownRequest = firstWithTools(env, "check:prompt-own");
      // An agent with no `system` of its own gets the host's prompt, opening its first system message.
      const opening = systemText(hostRequest).split("\n")[0] ?? "";
      const at = {
        opening: ownRequest.raw.indexOf(opening),
        own: ownRequest.raw.indexOf(PROBE.conductorPrompt),
      };
      expect(opening.length > 0, "the host sent its own agent no system prompt");
      expect(at.own >= 0, "the registered agent's prompt never reached the model");
      expect(at.opening >= 0, "the registered agent lost the host's own prompt");
      expect(at.opening < at.own, "the registered agent's prompt came before the host's");
      expect(!hostRequest.raw.includes(PROBE.conductorPrompt), "another agent got the prompt");
      expect(
        !ownRequest.raw.includes(PROBE.conductorName),
        "the model read the agent's display name"
      );
    },
  },
  {
    // The README tells scripts to name the Conductor: without OMH, `build` runs one that names none.
    name: "a missing agent: `opencode run --agent` fails, and no other agent answers (#32)",
    run: async (env) => {
      const marker = "check:missing-agent";
      const run = await env.runCli(marker, 10_000, { agent: "missing" });
      expect(run.exitCode === 1, `it exited ${run.exitCode}`);
      expect(env.model.requests(marker).length === 0, "another agent answered");
    },
  },
  {
    name: "registerAgent: a session that names no agent, `opencode run` and the TUI's new session run the Conductor, and OMH checks their work, unless the user's `default_agent` names another or the folder is in no git repo (#126)",
    run: async (env) => {
      for (const [name, setup, agent] of [
        ["default-unset", {}, AGENT.conductor],
        ["default-build", { defaultAgent: "build" }, "build"],
        ["default-no-git", { git: false }, "build"],
      ] as const) {
        const directory = env.projectUnder(name, ALLOW_ALL, { ...checks(TOUCH), ...setup });
        const file = join(directory, TOUCHED);
        // OMH looks up which agent is the default, and would check nothing if it found another one.
        const gated = agent === AGENT.conductor;
        const expectGated = (work: string) =>
          expect(
            existsSync(file) === gated,
            `${name}: OMH ${gated ? "did not check" : "checked"} the work of ${work}`
          );
        const marker = `check:${name}`;
        const replies = [adds("by-client"), { text: "done" }];
        const { session, since } = await prompt(env, marker, replies, undefined, directory);
        const inSession = await firstAsker(env, since);
        expect(inSession === agent, `${name}: a client's session ran ${inSession}`);
        await inactive(env, session);
        expectGated("a client's session");

        rmSync(file, { force: true });
        env.model.script({ when: marker, ...adds("by-run") }, { when: marker, text: "done" });
        const started = Date.now();
        const run = await env.runCli(marker, 10_000, { directory });
        expect(run.exitCode === 0, `${name}: \`opencode run\` exited ${run.exitCode}`);
        const inRun = await firstAsker(env, started);
        expect(inRun === agent, `${name}: \`opencode run\` ran ${inRun}`);
        expectGated("`opencode run`");

        await using tui = env.openTui({ directory });
        const [named, other] = agent === "build" ? ["Build", "Conductor"] : ["Conductor", "Build"];
        await until(async () => tui.drew(named), `${name}: the TUI never named ${named}`);
        expect(!tui.drew(other), `${name}: the TUI named ${other}`);
      }
    },
  },
];

/** The agent of the first call that the host judged since then, in a project of OMH's features. */
async function firstAsker(env: Env, since: number): Promise<string> {
  const { asked } = await env.waitFor((r) => r.event === "evaluate", since);
  return (asked as { agent: string }).agent;
}

/** The text of a request's first system message. */
function systemText(request: Request): string {
  const content = request.messages.find((m) => m.role === "system")?.content;
  if (typeof content === "string") return content;
  const parts = Array.isArray(content) ? (content as { text?: unknown }[]) : [];
  return parts.map((part) => (typeof part.text === "string" ? part.text : "")).join("");
}
