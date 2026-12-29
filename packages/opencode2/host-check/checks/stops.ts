// The agent's stops, and the notices posted at one.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT, type Idle } from "@omh/core";
import { hasPipefail, PIPEFAIL } from "../../src/hooks/tools";
import { type Check, expect } from "../check";
import { inactive, prompt, promptConductor, stopOf, until, untilInInbox } from "../drive";
import { PROBE } from "../probe";
import { checks, UNNAMED } from "../projects";
import { adds, shell } from "../replies";
import { repliesIn, rows, withTools } from "../seen";
import { ALLOW_ALL } from "../server";

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

export const STOPS: readonly Check[] = [
  {
    name: "onIdle, postNotice: a notice posted at a stop wakes the agent (#6, #8)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:notice", [
        { when: PROBE.notice, text: PROBE.afterNotice },
        { text: "first stop" },
      ]);
      const first = await stopOf(env, session, since);
      await env.waitFor((r) => r.event === "idle" && r.session === session && r.t > first.t, since);
      await inactive(env, session);
      const [before, after] = await repliesIn(env, session);
      expect(before === "first stop", `the reply at the first stop is ${JSON.stringify(before)}`);
      expect(after === PROBE.afterNotice, "the agent did not answer the notice");
      expect(env.model.requests(PROBE.notice).length > 0, "no model request carried the notice");
      expect(
        rows(env, "prompt", session, since).length === 1,
        "the notice arrived as a user prompt"
      );
    },
  },
  {
    name: "onIdle, postNotice: a quiet notice posted at a stop adds no request, and the agent reads it with the next prompt (#60)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:quiet-notice", [
        { text: "first stop" },
        { text: "second stop" },
      ]);
      await stopOf(env, session, since);
      await untilInInbox(env, session, PROBE.quietNotice);
      await inactive(env, session);
      const requests = () => withTools(env, "check:quiet-notice");
      expect(requests().length === 1, `the first run took ${requests().length} requests, not 1`);

      const second = Date.now();
      await env.client.session.prompt({ sessionID: session, text: "probe-next-prompt" });
      await stopOf(env, session, second);
      await inactive(env, session);
      const [, next, ...more] = requests();
      expect(more.length === 0, `the next prompt took ${more.length + 1} requests, not 1`);
      const raw = next?.raw ?? "";
      const notice = raw.indexOf(PROBE.quietNotice);
      expect(notice >= 0, "the next request did not carry the notice");
      expect(notice < raw.indexOf("probe-next-prompt"), "the notice came after the prompt");
    },
  },
  {
    name: "onIdle, postNotice: in a project with no check, `opencode run` that adds a file exits 0, and OMH's quiet notice neither holds it nor adds a request (#64, #127)",
    run: async (env) => {
      const directory = env.projectUnder("unnamed-run", ALLOW_ALL, UNNAMED);
      const marker = "check:unnamed-run";
      env.model.script({ when: marker, ...adds("by-run") }, { when: marker, text: "done" });
      const since = Date.now();
      const run = await env.runCli(marker, 10_000, { directory });
      expect(!run.killed, "`opencode run` had not exited after 10 s");
      expect(run.exitCode === 0, `it exited ${run.exitCode} and printed ${run.stderr}`);
      expect(existsSync(join(directory, "by-run.txt")), "the agent added no file");
      const session = String((await env.waitFor((r) => r.event === "evaluate", since)).session);
      await untilInInbox(env, session, "no check yet");
      await inactive(env, session);
      const requests = withTools(env, marker).length;
      expect(requests === 2, `the run took ${requests} requests`);
    },
  },
  {
    name: "onIdle: the user's interrupt aborts a stop's signal (#6)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:hold", [{ text: "stop" }]);
      await env.waitFor((r) => r.event === "holding" && r.session === session, since);
      await env.client.session.interrupt({ sessionID: session });
      const released = await env.waitFor(
        (r) => r.event === "released" && r.session === session,
        since,
        10_000
      );
      expect(released.aborted === true, "the stop's signal did not abort on the interrupt");
    },
  },
  {
    name: "onIdle: a stop gives the line of each shell left running, as the host runs it, and one's end wakes the agent to a stop without it (#6, #21, #164)",
    run: async (env) => {
      const line = `: ${PROBE.joinMarker}; sleep 2`;
      const { session, since } = await prompt(env, "check:shells", [
        // The second passes its timeout, and the host moves it to the background.
        {
          tools: [
            ...shell("sleep 1", { background: true }).tools,
            ...shell(`${line}; git status`, { timeout: 300 }).tools,
          ],
        },
        { text: "left them running" },
        { text: "one ended" },
        { text: "both ended" },
      ]);
      const stopWith = (shells: string[], after: number) =>
        env.waitFor((r) => {
          const idle = r.event === "idle" && r.session === session ? r.idle : undefined;
          const lines = (idle as Idle | undefined)?.background.shells;
          return JSON.stringify(lines?.toSorted()) === JSON.stringify(shells);
        }, after);
      const sent = hasPipefail(env.shell)
        ? `${PIPEFAIL}${line} && { git status; }`
        : `${line}; git status`;
      const both = await stopWith([sent, "sleep 1"].toSorted(), since);
      const one = await stopWith([sent], both.t);
      await stopWith([], one.t);
    },
  },
  {
    name: "onIdle: beside the Conductor's own run of the check in the background OMH starts none, and `opencode run` stays for the one after it (#164)",
    run: async (env) => {
      const check = "echo start >> .git/runs && sleep 1 && echo end >> .git/runs";
      const directory = env.projectUnder("check-in-background", ALLOW_ALL, checks(check));
      const marker = "check:own-run-in-background";
      const replies = [adds("own-run"), shell(check, { background: true }), { text: "waiting" }];
      env.model.script(...replies.map((reply) => ({ when: marker, ...reply })));
      const run = await env.runCli(marker, 20_000, { agent: AGENT.conductor, directory });
      expect(run.exitCode === 0, `\`opencode run\` exited ${run.exitCode}: ${run.stderr}`);
      const runs = readFileSync(join(directory, ".git/runs"), "utf8").trim().split("\n").join(" ");
      expect(runs === "start end start end", `the runs of the check went: ${runs}`);
    },
  },
  {
    // The host waits for the stop's work, so without its end the agent would answer after 30 seconds.
    name: "onIdle, onUserPrompt, exec: a prompt sent while OMH runs the check at a stop reaches OMH at once, which ends the run, and it is in the agent's next request, also when another plugin's hook holds it up (#200)",
    run: async (env) => {
      const pidFile = ".git/omh-check-pid";
      const check = checks(`echo $$ > ${pidFile} && sleep 30`);
      const directory = env.projectUnder("check-prompted", ALLOW_ALL, check);
      const { session } = await promptConductor(env, "check:prompted", directory, adds("typed"));
      const pid = () => Number(readFileSync(join(directory, pidFile), "utf8"));
      const began = async () => existsSync(join(directory, pidFile)) && pid() > 0;
      await until(began, "the check never began");
      const run = pid();
      const next = `check:prompted-next ${PROBE.slowMarker}`;
      const requests = () => withTools(env, "check:prompted");
      const before = requests().length;
      env.model.script({ when: next, text: "answered" });
      await env.client.session.prompt({ sessionID: session, text: next });
      await until(async () => requests().length > before, "the prompt waited for the check");
      expect(requests()[before]?.raw.includes(next) === true, "the run went on without the prompt");
      expect(!isRunning(run), "the check still ran");
      await env.client.session.interrupt({ sessionID: session });
      await inactive(env, session);
    },
  },
  {
    name: "onIdle, onUserPrompt: an empty reply ends in one stop, and the nudge the host may send after it is no user prompt (#6, #108)",
    run: async (env) => {
      const marker = "check:empty-reply";
      const { session, since } = await prompt(env, marker, [{ text: "" }, { text: "done" }]);
      await stopOf(env, session, since);
      await inactive(env, session);
      // Up to 2.6.4 the run stops on the empty reply. From 2.6.5 the host asks the model again.
      const nudged = withTools(env, marker).length > 1;
      const reply = nudged ? "done" : "";
      expect(
        rows(env, "prompt", session, since).length === 1,
        "the host's nudge arrived as a user prompt"
      );
      const stops = rows(env, "idle", session, since).length;
      expect(stops === 1, `the run stopped ${stops} times`);
      const last = (await repliesIn(env, session)).at(-1) ?? "";
      expect(last === reply, `the run ended on the reply ${JSON.stringify(last)}`);
    },
  },
];
