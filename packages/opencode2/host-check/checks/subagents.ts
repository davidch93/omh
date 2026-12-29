// Which subagents the Conductor starts, and what they may ship.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT } from "@omh/core";
import { type Check, expect } from "../check";
import { inactive, prompt, promptConductor, until } from "../drive";
import { jsonLines } from "../lines";
import type { Reply } from "../model";
import { PROBE, promptOf } from "../probe";
import { checks, folder } from "../projects";
import { AUTOMATION, adds, script, shell, start, startArgs } from "../replies";
import { isFrom, repliesIn, toolOutputs, withTools } from "../seen";
import { ALLOW_ALL, type Env, git } from "../server";

export const SUBAGENTS: readonly Check[] = [
  {
    name: "registerAgent: an agent starts neither a subagent it is denied nor an internal agent, from a script either, under a project that allows all (#23, #152)",
    run: async (env) => {
      const byScript = (agent: string) =>
        script(`return await tools.subagent(${JSON.stringify(startArgs(agent, "probe"))});`);
      const { session, since } = await prompt(
        env,
        "check:subagents",
        [
          start(AGENT.general, "probe"),
          byScript(AGENT.general),
          start(AGENT.critic, "probe"),
          byScript(AGENT.critic),
          start(AGENT.explore, "probe"),
          { text: "done" },
          { text: "done" },
        ],
        AGENT.conductor
      );
      const child = await env.waitFor(
        (r) =>
          r.event === "prompt" &&
          (r.prompt as { session: { parentID?: string } }).session.parentID === session,
        since
      );
      const started = (child.prompt as { agent: string }).agent;
      expect(started === AGENT.explore, `the first subagent to start is ${started}`);
      const read = toolOutputs(withTools(env, "check:subagents").slice(-1));
      const refusals = [/may not start general/, /critic cannot run as a subagent/];
      for (const [i, refusal] of refusals.entries()) {
        const [called = "", scripted = ""] = read.slice(2 * i);
        expect(refusal.test(called), `the agent read ${called}, not ${refusal}`);
        // OpenCode 2.5 gives a script no plain tool.
        const refused = refusal.test(scripted) || scripted.includes("Unknown tool 'subagent'");
        expect(refused, `a script read ${scripted}, not ${refusal}`);
      }
    },
  },
  {
    name: "topAgent, onToolBefore: a subagent from the user's config pushes nothing for the Conductor, nor does one that it starts, and its other ways out are closed (#152)",
    run: async (env) => {
      const mine = promptOf(PROBE.userAgent);
      const deeper = "probe-as-deeper";
      const { directory, published } = withRemote(env, "user-subagent");
      const before = published();
      const { session } = await promptConductor(
        env,
        "check:user-subagent",
        directory,
        adds("by-conductor"),
        start(PROBE.userAgent, "probe"),
        { text: "waiting" },
        shell("git push"),
        // It works on past the Conductor's stop.
        { when: mine, delayMs: 1_000, ...shell(commits(RED)) },
        { when: mine, ...shell("git push") },
        { when: mine, ...script(`return await ${AUTOMATION};`) },
        { when: mine, ...script(`return await tools.opencode.session.create({ prompt: "x" });`) },
        { when: mine, ...start(AGENT.general, deeper) },
        // Its own requests carry `deeper` from here on.
        { when: mine, text: "waiting" },
        { when: mine, text: "done" },
        { when: deeper, ...shell("git push") }
      );

      const read = () => toolOutputs(withTools(env, mine).slice(-1));
      await until(async () => read().length === 5, "the subagent did not make its calls");
      const [, push = "", automation = "", another = "", started = ""] = read();
      const refusal = "a subagent may not push";
      expect(push.includes(refusal), `its push read ${push}`);
      expect(automation.includes("may not use automations"), `its automation read ${automation}`);
      expect(
        // OpenCode 2.5 gives a script no session calls.
        /may not start or prompt another session|Unknown tool/.test(another),
        `its session call read ${another}`
      );
      // OpenCode 2.5 lets no subagent start another.
      if (!started.includes("depth limit")) {
        const below = () =>
          toolOutputs(withTools(env, deeper).filter(({ raw }) => !raw.includes(mine)));
        await until(async () => below().length > 0, "the subagent below it made no call");
        expect(below()[0]?.includes(refusal) === true, `the push below it read ${below()[0]}`);
      }

      const kinds = () => trace(directory).map((row) => row.kind);
      await until(async () => kinds().includes("ship"), "OMH never judged the Conductor's push");
      await inactive(env, session);
      const first = kinds().filter((kind) => kind !== "request");
      expect((await repliesIn(env, session)).includes("waiting"), "the Conductor never stopped");
      expect(
        first.slice(0, 3).join(", ") === "start, receipt, ship",
        `the stop while the subagent worked was not left alone: ${first.join(", ")}`
      );
      const ship = trace(directory).find((row) => row.kind === "ship");
      expect(
        ship?.verdict === "refused",
        `its commit was ${ship?.verdict} on the Conductor's push`
      );
      expect(published().join() === before.join(), `the remote got ${published().join(", ")}`);
    },
  },
  {
    name: "topAgent, onIdle, onToolBefore: a stop checks what a subagent from the project's config did, the Conductor pushes it, and `build`'s subagent pushes unchecked in the same session (#152)",
    run: async (env) => {
      const marker = "check:project-subagent";
      const mine = promptOf(PROBE.projectAgent);
      const { directory, published } = withRemote(env, "project-subagent");
      const [first] = published();
      const { session } = await promptConductor(
        env,
        marker,
        directory,
        start(PROBE.projectAgent, "probe"),
        { text: "waiting" },
        { when: mine, delayMs: 1_000, ...shell(commits("green.txt")) }
      );
      const ready = () => trace(directory).some((row) => row.to === "ready");
      await until(async () => ready(), "no stop checked the subagent's work");
      await inactive(env, session);
      expect(published()[0] === first, "the commit went out before the Conductor pushed it");

      const next = async (...replies: Reply[]) => {
        env.model.script(...replies);
        await env.client.session.prompt({ sessionID: session, text: marker });
      };
      const latest = (file: string) =>
        until(async () => published()[0] === `add ${file}`, `the commit of ${file} never went out`);
      await next({ when: marker, ...shell("git push") });
      await latest("green.txt");
      await inactive(env, session);

      await env.client.session.switchAgent({ sessionID: session, agent: "build" });
      await next(
        { when: marker, ...start(PROBE.projectAgent, "probe") },
        { when: mine, ...shell(commits(RED)) },
        { when: mine, ...shell("git push") }
      );
      await latest(RED);
      await inactive(env, session);
      const judged = trace(directory).filter((row) => row.kind === "ship");
      const verdicts = judged.map((row) => row.verdict).join(", ");
      expect(verdicts === "ok", `OMH judged the pushes ${verdicts}`);
    },
  },
  {
    // The host lists the server at each stop, and no report of it will come.
    name: "onIdle: a stop checks what a subagent did beside the server that it leaves running",
    run: async (env) => {
      // Before it, the shell has no `persistent`, and a subagent's shell brings a second report.
      if (!isFrom(env, [2, 7, 0])) return;
      // Its prompt alone would match the check before too, whose subagent may still be at work.
      const mine = "probe-as-server";
      const { directory } = withRemote(env, "subagent-server");
      await promptConductor(
        env,
        "check:subagent-server",
        directory,
        start(PROBE.projectAgent, mine),
        { text: "waiting" },
        { when: mine, ...shell(commits("green.txt")) },
        { when: mine, ...shell("sleep 30", { persistent: true }) }
      );
      const ready = () => trace(directory).some((row) => row.to === "ready");
      await until(async () => ready(), "no stop checked the subagent's work");
    },
  },
];

/** The file that fails the check of a `withRemote` project. */
const RED = "red.txt";

const commits = (file: string) => `touch ${file} && git add -A && git commit -qm 'add ${file}'`;

/**
 * A project of OMH's features with a subagent of its own, and a remote that has its first commit.
 * `published` gives the subjects of the commits that the remote has, the latest first.
 */
function withRemote(env: Env, name: string) {
  const setup = { ...checks(`test ! -f ${RED}`), ownAgent: true };
  const directory = env.projectUnder(name, ALLOW_ALL, setup);
  const remote = folder(env, `${name}.git`);
  git(remote, "init", "-q", "--bare");
  git(directory, "remote", "add", "origin", remote);
  git(directory, "push", "-q", "-u", "origin", "HEAD:main");
  git(directory, "branch", "-m", "main");
  const published = () => git(remote, "log", "--format=%s", "main").split("\n");
  return { directory, published };
}

/** The rows of OMH's trace in the project, oldest first. */
function trace(directory: string): { kind: string; to?: string; verdict?: string }[] {
  const file = join(directory, ".git/omh/events.jsonl");
  return existsSync(file) ? jsonLines(readFileSync(file, "utf8")) : [];
}
