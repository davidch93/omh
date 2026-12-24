// The questions the user gets: OMH's, and an agent's own.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Check, expect } from "../check";
import { inactive, prompt, stopOf, until } from "../drive";
import { PROBE, type Row } from "../probe";
import { asks, shell } from "../replies";
import { callOf, only, rows } from "../seen";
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
  {
    name: "onToolAfter: an agent's question comes with the user's answer beside it, and one they dismiss ends the run without a result (#162)",
    run: async (env) => {
      const marker = "check:agent-asks";
      const { session, since } = await prompt(env, marker, [asks(PROBE.agentQuestion), DONE]);
      const { formID, key } = await agentForm(env, session);
      const answer = { [key]: PROBE.typedAnswer };
      await env.client.session.form.reply({ sessionID: session, formID, answer });
      await stopOf(env, session, since);
      const after = only(env, "toolAfter", session, since);
      const { output, failed } = after.result as { output: string; failed: unknown };
      expect(callOf(after).kind === "question", `the call's kind is ${callOf(after).kind}`);
      expect(output.includes(`"${PROBE.agentQuestion}"="${PROBE.typedAnswer}"`), output);
      expect(failed === false, "an answered question reads as failed");

      const again = await prompt(env, marker, [asks(PROBE.agentQuestion), DONE]);
      const { formID: open } = await agentForm(env, again.session);
      await env.client.session.form.cancel({ sessionID: again.session, formID: open });
      await env.waitFor((r) => r.event === "runEnd" && r.session === again.session, again.since);
      await inactive(env, again.session);
      const seen = rows(env, "toolAfter", again.session, again.since).length;
      expect(seen === 0, "a dismissed question reached onToolAfter");
    },
  },
  {
    // The host's error reads like any result, so without `failed` it would pass for the user's answer.
    name: "onToolAfter: an agent's question that `opencode run` can't ask comes as failed (#162)",
    run: async (env) => {
      const marker = "check:agent-asks-nobody";
      env.model.script(...[asks(PROBE.agentQuestion), DONE].map((r) => ({ when: marker, ...r })));
      const since = Date.now();
      await env.runCli(marker, 10_000);
      const isQuestion = (r: Row) => r.event === "toolAfter" && callOf(r).kind === "question";
      const { result } = await env.waitFor(isQuestion, since);
      expect((result as { failed: unknown }).failed === true, JSON.stringify(result));
    },
  },
];

const DONE = { text: "done" };

/** The form that the agent's question opened in the session, and the key of its one field. */
async function agentForm(env: Env, session: string): Promise<{ formID: string; key: string }> {
  const list = () => env.client.session.form.list({ sessionID: session });
  await until(async () => (await list()).length > 0, "the agent's question opened no form");
  const [form] = await list();
  const key = form && "fields" in form ? form.fields[0]?.key : undefined;
  if (!form || key === undefined) throw new Error("the agent's question has no field to answer");
  return { formID: form.id, key };
}

/** The id of the form OMH's question opened in the session, once the probe sees it open. */
async function openForm(env: Env, session: string, since: number): Promise<string> {
  const asking = await env.waitFor((r) => r.event === "asking" && r.session === session, since);
  expect(asking.open === true, "hasOpenQuestion was false while OMH asked");
  const [form] = await env.client.session.form.list({ sessionID: session });
  if (!form) throw new Error("no form is open in the session");
  return form.id;
}
