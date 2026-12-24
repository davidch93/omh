// The agent's stops, and the notices posted at one.
import type { Idle } from "@omh/core";
import { type Check, expect } from "../check";
import { inactive, prompt, repliesIn, stopOf, until } from "../drive";
import { PROBE } from "../probe";
import { shell } from "../replies";
import { rows, withTools } from "../seen";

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
      await until(async () => {
        const inbox = await env.client.session.inbox.list({ sessionID: session });
        return JSON.stringify(inbox).includes(PROBE.quietNotice);
      }, "the quiet notice never reached the session's inbox");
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
    name: "onIdle, postNotice: `opencode run` exits 0 after a quiet notice, having taken one request (#64)",
    run: async (env) => {
      const marker = "check:quiet-notice";
      // The check above ran the same marker, so only what this run adds is counted.
      const earlier = withTools(env, marker).length;
      env.model.script({ when: marker, text: "first stop" });
      const since = Date.now();
      const run = await env.runCli(marker, 10_000);
      expect(!run.killed, "`opencode run` had not exited after 10 s");
      expect(run.exitCode === 0, `\`opencode run\` exited ${run.exitCode}: ${run.stderr}`);
      const { session } = await env.waitFor((r) => r.event === "idle", since);
      await until(async () => {
        const inbox = await env.client.session.inbox.list({ sessionID: String(session) });
        return JSON.stringify(inbox).includes(PROBE.quietNotice);
      }, "the quiet notice never reached the session's inbox");
      await inactive(env, String(session));
      const taken = withTools(env, marker).length - earlier;
      expect(taken === 1, `the run took ${taken} requests, not 1`);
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
    name: "onIdle: a stop counts the shells left running, and one's end wakes the agent to a stop with fewer (#6, #21)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:shells", [
        shell("sleep 1", { background: true }),
        { text: "left it running" },
        { text: "it ended" },
      ]);
      const stopWith = (shells: number, after: number) =>
        env.waitFor((r) => {
          const idle = r.event === "idle" && r.session === session ? r.idle : undefined;
          return (idle as Idle | undefined)?.background.shells === shells;
        }, after);
      const left = await stopWith(1, since);
      await stopWith(0, left.t);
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
