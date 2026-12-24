// OMH's questions to the user.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Check, expect } from "../check";
import { inactive, prompt, stopOf, until } from "../drive";
import { PROBE } from "../probe";
import { shell } from "../replies";
import type { Env } from "../server";

export const QUESTIONS: readonly Check[] = [
  {
    name: "ask, hasOpenQuestion: a question as a form, answered by the user (#6)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:ask", [{ text: "stop" }]);
      const formID = await openForm(env, session, since);
      await env.client.session.form.reply({
        sessionID: session,
        formID,
        answer: { answer: "yes" },
      });
      const answered = await env.waitFor(
        (r) => r.event === "answered" && r.session === session,
        since
      );
      expect(
        JSON.stringify(answered.answer) === '{"kind":"option","id":"yes"}',
        `the answer is ${JSON.stringify(answered.answer)}`
      );
      expect(answered.openAfter === false, "hasOpenQuestion stayed true after the answer");
    },
  },
  {
    name: "ask: the TUI shows the question in a session already open (#6)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:tui", [{ text: PROBE.tuiReply }]);
      await stopOf(env, session, since);
      await using tui = env.openTui({ session });
      // Opening a session reads its forms, so a question asked before then would show by itself.
      await until(async () => tui.drew(PROBE.tuiReply), "the TUI did not open the session");
      env.model.script({ text: "stop" });
      const asked = Date.now();
      await env.client.session.prompt({ sessionID: session, text: "check:ask" });
      const formID = await openForm(env, session, asked);
      await until(
        async () => tui.drew(PROBE.question),
        "the question is open, and the TUI does not show it: the user would wait for nothing"
      );
      const answer = { answer: "yes" };
      await env.client.session.form.reply({ sessionID: session, formID, answer });
      await inactive(env, session);
    },
  },
  {
    name: "ask: `opencode run` closes the question and exits 1, and its error says what OMH asked (#126)",
    run: async (env) => {
      const marker = "check:ask";
      env.model.script({ when: marker, text: "stop" });
      const since = Date.now();
      const run = await env.runCli(marker, 10_000);
      expect(run.exitCode === 1, `it exited ${run.exitCode}`);
      expect(run.stderr.includes(`OMH: ${PROBE.questionTitle}`), `it printed ${run.stderr}`);
      const { answer, session } = await env.waitFor((r) => r.event === "answered", since);
      const given = JSON.stringify(answer);
      expect(given === '{"kind":"dismissed"}', `the answer is ${given}`);
      await inactive(env, String(session));
    },
  },
  {
    name: "onToolBefore, ask: a shell call waits for the user's answer, and runs on a yes (#19)",
    run: async (env) => {
      const file = join(env.project, "probe-asked.txt");
      const { session, since } = await prompt(env, "check:hook-ask", [
        shell(`touch probe-asked.txt # ${PROBE.askMarker}`),
        { text: "done" },
      ]);
      const formID = await openForm(env, session, since);
      expect(!existsSync(file), "the command ran before the answer");
      await env.client.session.form.reply({
        sessionID: session,
        formID,
        answer: { answer: "yes" },
      });
      await stopOf(env, session, since);
      expect(existsSync(file), "the command did not run after the yes");
    },
  },
  {
    name: "onToolBefore, ask: the user's interrupt closes the question, and the shell call never runs (#19)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:hook-drop", [
        shell(`touch probe-dropped.txt # ${PROBE.askMarker}`),
        { text: "done" },
      ]);
      await openForm(env, session, since);
      await env.client.session.interrupt({ sessionID: session });
      const answered = await env.waitFor(
        (r) => r.event === "answered" && r.session === session,
        since
      );
      await inactive(env, session);
      expect(
        JSON.stringify(answered.answer) === '{"kind":"dismissed"}',
        `the answer is ${JSON.stringify(answered.answer)}`
      );
      const open = await env.client.session.form.list({ sessionID: session });
      expect(open.length === 0, "the form stayed open after the interrupt");
      expect(!existsSync(join(env.project, "probe-dropped.txt")), "the dropped command ran");
    },
  },
];

/** The id of the form OMH's question opened in the session, once the probe sees it open. */
async function openForm(env: Env, session: string, since: number): Promise<string> {
  const asking = await env.waitFor((r) => r.event === "asking" && r.session === session, since);
  expect(asking.open === true, "hasOpenQuestion was false while OMH asked");
  const [form] = await env.client.session.form.list({ sessionID: session });
  if (!form) throw new Error("no form is open in the session");
  return form.id;
}
