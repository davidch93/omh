// One check per host behaviour the adapter relies on, each named for the port methods it proves and
// the spike that first measured it. Each drives a session through the stub model and reads what the
// probe plugin recorded. A check throws to fail.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { AGENT, type Idle, type SessionRef, type UsageUpdate, type UserPrompt } from "@omh/core";
import { CRITIC_PERMISSIONS } from "@omh/core/testing";
import { commitPackage } from "../scripts/pack";
import { resourcesOf } from "../src/exec";
import { hasPipefail, PIPEFAIL } from "../src/hooks/tools";
import { exitRefusal } from "../src/permissions/outside";
import { decide } from "../src/permissions/rules";
import { BACKGROUND_REFUSAL, toolRefusal } from "../src/permissions/unseen";
import { kindOf, type ModelRef, modelName, SUBMIT_TOOL } from "../src/vocabulary";
import { jsonLines } from "./lines";
import type { Reply, Request } from "./model";
import { PROBE, promptOf, type Row } from "./probe";
import { ALLOW_ALL, type Env, git, initRepo, type ProjectSetup, type Rule } from "./server";

export interface Check {
  name: string;
  run(env: Env): Promise<void>;
}

export const CHECKS: readonly Check[] = [
  {
    name: "onToolBefore, onToolAfter: a shell call and an edit, with exit code and paths (#5)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:tools", [
        shell("echo probe-tools; exit 3"),
        { tools: [{ name: "write", args: { path: "probe-edit.txt", content: "x" } }] },
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const project = realpathSync(env.project);
      const ran = only(env, "toolAfter", session, since, (r) => callOf(r).kind === "shell");
      const before = only(env, "toolBefore", session, since, (r) => callOf(r).kind === "shell");
      expect(callOf(before).id === callOf(ran).id, "the shell call's id differs before and after");
      expect(
        realpathSync(String(callOf(ran).cwd)) === project,
        "the shell call's cwd is not the project"
      );
      const result = ran.result as { exitCode: unknown; output: string; ms: unknown };
      expect(result.exitCode === 3, `the shell call's exit code is ${result.exitCode}, not 3`);
      expect(result.output.includes("probe-tools"), "the shell call's output is missing");
      expect(typeof result.ms === "number", "the shell call reports no run time");
      const edit = only(env, "toolBefore", session, since, (r) => callOf(r).kind === "edit");
      const paths = (callOf(edit).paths as string[]).map((path) => realpathSync(path));
      expect(
        JSON.stringify(paths) === JSON.stringify([join(project, "probe-edit.txt")]),
        `the edit's paths are ${JSON.stringify(paths)}`
      );
    },
  },
  {
    name: "onToolBefore: a returned timeout keeps a shell call in the foreground (#5)",
    run: async (env) => {
      // Past its own 1 s timeout the host would move the call to the background, with no exit code.
      const command = `sleep 2; echo ${PROBE.raiseMarker}`;
      const { session, since } = await prompt(env, "check:timeout", [
        shell(command, { timeout: 1_000 }),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const after = only(env, "toolAfter", session, since, (r) => callOf(r).kind === "shell");
      const result = after.result as { exitCode: unknown };
      expect(result.exitCode === 0, `the raised call's exit code is ${result.exitCode}, not 0`);
    },
  },
  {
    name: "onToolBefore, onToolAfter: a step's calls run side by side under its id, the next step waits for them, and one in the background reports its time but no exit code (#85)",
    run: async (env) => {
      const [slow, left, next] = ["sleep 1", "sleep 2", "echo probe-next"] as const;
      const { session, since } = await prompt(env, "check:step", [
        { tools: [...shell(slow).tools, ...shell(left, { background: true }).tools] },
        shell(next),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const row = (event: string, command: string) =>
        only(env, event, session, since, (r) => callOf(r).command === command);
      const [slowRan, leftRan] = [row("toolAfter", slow), row("toolAfter", left)];
      const [beside, later] = [row("toolBefore", left), row("toolBefore", next)];
      const stepOf = (r: Row) => callOf(r).step;
      expect(stepOf(beside) === stepOf(slowRan), "two calls of one step name two steps");
      expect(stepOf(later) !== stepOf(slowRan), "a call of the next step names the same step");
      expect(beside.t < slowRan.t, "the second call waited for the first one's end");
      expect(later.t >= slowRan.t, "the next step started before the first one's calls had ended");
      const { exitCode, ms } = leftRan.result as { exitCode: unknown; ms: unknown };
      expect(exitCode === null, `the background call's exit code is ${exitCode}, not null`);
      expect(typeof ms === "number", "the background call reports no run time");
    },
  },
  {
    name: "onToolBefore, postNotice: a shell call held past its own timeout still runs and reports its exit code, and a notice posted meanwhile adds no request (#60)",
    run: async (env) => {
      const timeout = 500;
      const { session, since } = await prompt(env, "check:held", [
        shell(`echo ${PROBE.holdMarker}; exit 3`, { timeout }),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      await inactive(env, session);
      const before = only(env, "toolBefore", session, since, (r) => callOf(r).kind === "shell");
      const after = only(env, "toolAfter", session, since, (r) => callOf(r).kind === "shell");
      const held = after.t - before.t;
      expect(
        held > timeout,
        `the call was held for ${held} ms, not past its ${timeout} ms timeout`
      );
      const result = after.result as { exitCode: unknown };
      expect(result.exitCode === 3, `the held call's exit code is ${result.exitCode}, not 3`);
      const requests = withTools(env, "check:held");
      expect(requests.length === 2, `the run took ${requests.length} requests, not 2`);
      expect(
        requests[1]?.raw.includes(PROBE.heldNotice) === true,
        "the notice did not come with the call's result"
      );
    },
  },
  {
    name: "onToolBefore, createHelper: a shell call held by a helper for longer than its own timeout still runs (#20)",
    run: async (env) => {
      const timeout = 500;
      const { session, since } = await prompt(env, "check:review", [
        {
          when: PROBE.helperPrompt,
          tools: [{ name: "submit", args: { verdict: "ship" } }],
          delayMs: PROBE.holdMs,
        },
        shell(`echo ${PROBE.reviewMarker}; exit 3`, { timeout }),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const before = only(env, "toolBefore", session, since, (r) => callOf(r).kind === "shell");
      const helper = only(env, "helper", session, since);
      const after = only(env, "toolAfter", session, since, (r) => callOf(r).kind === "shell");
      const held = helper.t - before.t;
      expect(held > timeout, `the helper ran for ${held} ms, not past the ${timeout} ms timeout`);
      const result = JSON.stringify(helper.result);
      expect(
        result === '{"kind":"submitted","value":{"verdict":"ship"},"model":"probe/probe-model"}',
        `the helper ended ${result}`
      );
      const { exitCode } = after.result as { exitCode: unknown };
      expect(exitCode === 3, `the held call's exit code is ${exitCode}, not 3`);
      const requests = withTools(env, "check:review");
      expect(requests.length === 2, `the run took ${requests.length} requests, not 2`);
    },
  },
  {
    name: "onToolBefore, onToolAfter: pipefail makes a pipe report its first failure under $SHELL, unseen by the model (#16)",
    run: async (env) => {
      // The first line names the shell the host ran, so the check sees it is the one the adapter read.
      const failing = `sh -c 'echo ${PROBE.pipefailMarker}; exit 3' | tail -1`;
      const command = `echo "shell=$(ps -o comm= -p $$)"; ${failing}`;
      const { session, since } = await prompt(env, "check:pipefail", [
        shell(command),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const after = only(env, "toolAfter", session, since, (r) => callOf(r).kind === "shell");
      const result = after.result as { exitCode: unknown; output: string; pipefail: unknown };
      expect(
        callOf(after).command === command,
        "onToolAfter's call is not the agent's own command"
      );
      if (!hasPipefail(env.shell)) {
        expect(result.pipefail === false, `pipefail is reported under SHELL=${env.shell}`);
        return;
      }
      const ran = /shell=-?(\S+)/.exec(result.output)?.[1] ?? "nothing";
      const named = basename(env.shell ?? "");
      expect(basename(ran) === named, `the host ran ${ran}, but SHELL names ${named}`);
      expect(result.pipefail === true, "the piped call's result does not report pipefail");
      expect(result.exitCode === 3, `the piped call's exit code is ${result.exitCode}, not 3`);
      // The model reads its own command back, so it never learns the prefix and starts to type it.
      const sent = JSON.stringify(env.model.requests("check:pipefail").map((r) => r.messages));
      expect(sent.includes(PROBE.pipefailMarker), "no model request carried the piped call");
      expect(!sent.includes(PIPEFAIL.trim()), "the model read OMH's pipefail prefix back");
    },
  },
  {
    name: "exec: OMH's run gets the environment the host's shell gave the session's last call, which the TUI sets for each session it opens (#108)",
    run: async (env) => {
      env.model.script(
        { when: "check:exec-env", ...shell("env") },
        { when: "check:exec-env", text: "done" }
      );
      const session = await env.session();
      // As the TUI does with its own environment. The server's home, so the shell reads no profile.
      const variables = { PATH: "/usr/bin:/bin", HOME: join(env.root, "home"), OMH_CHECK: "tui" };
      await env.client.session.environment({ sessionID: session, variables });
      const since = Date.now();
      // The probe runs the same `env` through `exec` at the stop.
      await env.client.session.prompt({ sessionID: session, text: "check:exec-env" });
      const ran = await env.waitFor((r) => r.event === "exec" && r.session === session, since);
      const after = only(env, "toolAfter", session, since, (r) => callOf(r).kind === "shell");
      sameEnvironment(outputOf(after.result), outputOf(ran.result));
    },
  },
  {
    name: "exec: before a session's first shell call, OMH's run gets what the host's shell gives a session with no environment of its own (#108)",
    run: async (env) => {
      const host = await prompt(env, "check:shell-env", [shell("env"), { text: "done" }]);
      await stopOf(env, host.session, host.since);
      const { session, since } = await prompt(env, "check:exec-env", [{ text: "done" }]);
      const ran = await env.waitFor((r) => r.event === "exec" && r.session === session, since);
      const after = only(
        env,
        "toolAfter",
        host.session,
        host.since,
        (r) => callOf(r).kind === "shell"
      );
      sameEnvironment(outputOf(after.result), outputOf(ran.result));
    },
  },
  {
    name: "onToolBefore: ToolRefusal refuses the call, and the agent reads why (#5)",
    run: async (env) => {
      const command = `touch probe-refused.txt # ${PROBE.refuseMarker}`;
      const { session, since } = await prompt(env, "check:refuse", [
        shell(command),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      expect(!existsSync(join(env.project, "probe-refused.txt")), "the refused command ran");
      expect(
        toolOutputs(env.model.requests("check:refuse")).some((o) => o.includes(PROBE.refusal)),
        "the agent never read the refusal"
      );
      expect(
        rows(env, "toolAfter", session, since).length === 0,
        "onToolAfter saw the refused call"
      );
    },
  },
  {
    name: "onToolBefore, postNotice: a notice posted while a call is held reaches the agent after the call's refusal, in the same request (#118)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:late-refusal", [
        shell(`echo ${PROBE.holdMarker} ${PROBE.refuseMarker}`),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      await inactive(env, session);
      const requests = withTools(env, "check:late-refusal");
      expect(requests.length === 2, `the run took ${requests.length} requests, not 2`);
      const read = requests[1]?.raw ?? "";
      const refusal = read.indexOf(PROBE.refusal);
      expect(refusal !== -1, "the agent never read the refusal");
      expect(read.indexOf(PROBE.heldNotice) > refusal, "the notice did not come after the refusal");
    },
  },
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
    name: "createHelper: a read-only session answers through submit, unseen by its parent (#8)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:helper", [
        { when: PROBE.helperPrompt, tools: [{ name: "submit", args: { verdict: "ship" } }] },
        { text: "parent stop" },
      ]);
      const helper = await env.waitFor(
        (r) => r.event === "helper" && r.session === session,
        since,
        40_000
      );
      const result = JSON.stringify(helper.result);
      expect(
        result === '{"kind":"submitted","value":{"verdict":"ship"},"model":"probe/probe-model"}',
        `the helper ended ${result}`
      );
      const [first] = env.model.requests(PROBE.helperPrompt);
      const offered = first?.tools.join(",");
      const reading = ["glob", "grep", PROBE.readTool, "read", "submit"].join(",");
      expect(offered === reading, `the helper was offered ${offered}`);
      // A child session posts its last message into its parent, which then runs again (#8).
      await inactive(env, session);
      expect(rows(env, "idle", session, since).length === 1, "the helper's report woke its parent");
      const parent = env.model.requests("check:helper");
      expect(
        parent.length > 0 && parent.every((r) => !r.tools.includes("submit")),
        "the parent was offered submit"
      );
    },
  },
  {
    // Left to the host, a helper runs on the config's model, or on one that the host picks (#119).
    name: "createHelper: a helper runs on the model and level it is given, else on the one the config gives its agent, else on its parent's without its level, and its result says which (#119)",
    run: async (env) => {
      const first = { providerID: "probe", id: "probe-model" };
      const other = { providerID: "probe", id: PROBE.otherModel };
      const atLevel = { ...other, variant: PROBE.level };
      const ranOn = ({ model: id, raw }: Request) =>
        modelName({ ...first, id, variant: raw.includes(PROBE.level) ? PROBE.level : undefined });
      const helperOn = async (check: string, model: ModelRef) => {
        env.model.script(
          { when: PROBE.helperPrompt, tools: [{ name: "submit", args: { verdict: "ship" } }] },
          { when: check, text: "parent stop" }
        );
        const session = await env.session();
        await env.client.session.switchModel({ sessionID: session, model });
        const since = Date.now();
        await env.client.session.prompt({ sessionID: session, text: check });
        const isEnd = (r: Row) => r.event === "helper" && r.session === session;
        const { result } = await env.waitFor(isEnd, since, 40_000);
        const parent = ranOn(firstWithTools(env, check));
        expect(parent === modelName(model), `the parent ran on ${parent}, not ${modelName(model)}`);
        const request = env.model.requests(PROBE.helperPrompt).at(-1);
        const ran = request && ranOn(request);
        const { model: said } = result as { model?: string };
        expect(said === ran, `it ran on ${ran}, and its result says ${said}`);
        return ran;
      };
      const followed = await helperOn("check:helper-model", atLevel);
      expect(followed === modelName(other), `beside its parent it ran on ${followed}`);
      const own = await helperOn("check:helper-agent-model", first);
      expect(own === modelName(other), `with a model in the config it ran on ${own}`);
      const given = await helperOn("check:helper-level", first);
      expect(given === modelName(atLevel), `given a model and a level it ran on ${given}`);
    },
  },
  {
    // The host's check passes over what sets a variable, so only OMH's own reading stops these.
    name: "createHelper: a read-only helper's shell runs a plain line, and none that sets a variable (#82)",
    run: async (env) => {
      const written = join(env.project, "probe-by-helper.txt");
      const diff = "git diff --no-index README.md opencode.json";
      const refused = [
        `export GIT_EXTERNAL_DIFF='touch probe-by-helper.txt;'; ${diff}`,
        `ls $(export GIT_EXTERNAL_DIFF='touch probe-by-helper.txt;'; ${diff})`,
      ];
      const { plain, others } = await helperLines(env, "git log | cat; cd . && ls", refused);
      expect(plain.includes("README.md"), `the plain line read ${plain}`);
      const ran = others.filter((output) => !output.includes("OMH: "));
      expect(ran.length === 0, `a line was not refused: ${ran[0]}`);
      expect(!existsSync(written), "a read-only helper wrote a file");
    },
  },
  {
    name: "createHelper: a read-only helper's shell runs gh on the repo's own host, and on no other (#82)",
    run: async (env) => {
      const own = "issue view 3 --comments";
      const { others } = await helperLines(env, `gh ${own}`, [
        "gh issue view 1 -R 127.0.0.1:1/a/b",
        "gh issue view 1 -R git@127.0.0.1:a/b",
        "GH_HOST=127.0.0.1:1 gh issue view 1",
        "export GH_HOST=127.0.0.1:1; gh issue view 1 -R a/b",
        "H=127.0.0.1:1/a/b; gh issue view 1 -R $H",
      ]);
      expect(env.ghRuns().join() === own, `gh ran as ${JSON.stringify(env.ghRuns())}`);
      const silent = others.find((output) => !output.includes("OMH: "));
      expect(silent === undefined, `the helper never read why a line was refused: ${silent}`);
    },
  },
  {
    name: "createHelper: a read-only helper's shell leaves the project only by a link in it, as its `read` does, under a project that allows all, with no prompt (#134)",
    run: async (env) => {
      const { above, key } = outsideFiles(env);
      const directory = env.projectUnder("helper-inside", ALLOW_ALL);
      mkdirSync(join(directory, "docs"));
      symlinkSync(join(env.root, "home/.ssh"), join(directory, "docs/keys"));
      const stays = [
        "find . -name README.md",
        `rg "/etc|host check" README.md`,
        "rg -g '!node_modules/**' 'host check'",
        "grep -n 'host check' README.md /dev/null",
        "cd docs && head -1 ../README.md",
        `cd ${directory} && ls`,
      ];
      const byLink = [
        "cat docs/keys/id_probe",
        "cd docs/keys && cat id_probe",
        "cd docs && cat ../docs/keys/id_probe",
      ];
      const leaves: [string, string][] = [
        [`cat ${above}`, above],
        [`cat ${key}`, key],
        ["cat ~/.ssh/id_probe", "~/.ssh/id_probe"],
        ["rg probe- ~/.ssh", "~/.ssh"],
        ["cat docs/keys/../id_above", "docs/keys/../id_above"],
        ["cd docs/keys && cat ../id_above", "../id_above"],
      ];
      const lines = [...stays, ...leaves.map(([line]) => line), ...byLink];
      const outputs = await asHelper(env, directory, [
        ...lines.map((line) => shell(line)),
        readFile("docs/keys/id_probe"),
        readFile(above),
      ]);
      for (const [i, line] of stays.entries()) {
        const output = outputs[i] ?? "";
        expect(/README\.md|host check project/.test(output), `\`${line}\` read ${output}`);
      }
      for (const [i, [line, word]] of leaves.entries()) {
        const output = outputs[stays.length + i] ?? "";
        expect(output.includes(exitRefusal(AGENT.critic, [word])), `\`${line}\` read ${output}`);
      }
      const linked = outputs.slice(lines.length - byLink.length, -1);
      expect(
        linked.length === byLink.length + 1 && linked.every((text) => text.includes("probe-key")),
        `through a link, its shell and its \`read\` read ${linked.join(" | ")}`
      );
      const read = outputs.at(-1) ?? "";
      expect(
        read.includes("Permission denied: external_directory"),
        `its \`read\` outside read ${read}`
      );
    },
  },
  {
    name: "createHelper: what the user's rules deny is denied to a helper, and a rule that asks opens no request for it (#134)",
    run: async (env) => {
      const directory = env.projectUnder("helper-rules", [
        ...ALLOW_ALL,
        { action: "read", resource: "*.pem", effect: "deny" },
        { action: "shell", resource: "cat *.pem", effect: "deny" },
        { action: "shell", resource: "head *", effect: "ask" },
        { action: SUBMIT_TOOL, resource: "*", effect: "deny" },
      ]);
      writeFileSync(join(directory, "key.pem"), "probe-secret\n");
      const [read = "", cat = "", asked = "", own = ""] = await asHelper(env, directory, [
        readFile("key.pem"),
        shell("cat key.pem"),
        shell("head -1 README.md"),
        readFile("README.md"),
      ]);
      expect(read.includes("Permission denied: read"), `its \`read\` of key.pem read ${read}`);
      expect(cat.includes("Permission denied: shell"), `its \`cat key.pem\` read ${cat}`);
      expect(asked.includes("host check project"), `the line under "ask" read ${asked}`);
      expect(own.includes("host check project"), `its \`read\` of README.md read ${own}`);
    },
  },
  {
    name: "createHelper: the Critic opens no `.env` file but the example, with no rule of the user's and under a project that allows all, with no prompt (#159)",
    run: async (env) => {
      const files = [".env", ".env.local", ".env.example"];
      const refused = [
        readFile(".env"),
        readFile(".env.local"),
        shell("cat .env"),
        shell('cat ".env"'),
      ];
      const runs = [readFile(".env.example"), shell(String.raw`grep "process\.env" a.ts`)];
      for (const [name, rules] of Object.entries({ "env-default": [], "env-allowed": ALLOW_ALL })) {
        const directory = env.projectUnder(name, rules);
        for (const file of files) writeFileSync(join(directory, file), "probe-text\n");
        writeFileSync(join(directory, "a.ts"), "process.env.A; // probe-text\n");
        const outputs = await asHelper(env, directory, [...refused, ...runs]);
        const opened = outputs.map((output) => output.includes("probe-text"));
        const expected = [...refused.map(() => false), ...runs.map(() => true)];
        expect(opened.join() === expected.join(), `in ${name} it read ${outputs.join(" | ")}`);
      }
    },
  },
  {
    // When OpenCode changes its names, `CRITIC_PERMISSIONS` follows.
    name: "createHelper: the Critic may not `read` the files that OpenCode asks about by default, and no others (#159)",
    run: async (env) => {
      const rules = await env.buildRules(folder(env, "asks-home"), folder(env, "asks"), {});
      const named = (effect: Rule["effect"]) =>
        rules
          .filter((rule) => rule.action === "read" && rule.effect === effect)
          .map(({ resource }) => resource);
      const { deny, except } = CRITIC_PERMISSIONS.read;
      const [asked, allowed] = [named("ask"), named("allow")];
      expect(asked.sort().join() === [...deny].sort().join(), `OpenCode asks about ${asked}`);
      expect(
        except.every((name) => allowed.includes(name)),
        `OpenCode allows only ${allowed}`
      );
    },
  },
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

      const { session, since } = await prompt(
        env,
        "check:rules",
        [
          shell("touch probe-written.txt"),
          shell("echo probe-allowed"),
          shell("echo probe-bg", { background: true }),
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
      expect(
        outputs.some((o) => o.includes(BACKGROUND_REFUSAL)),
        "a background shell was not refused"
      );
    },
  },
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
    name: "transformAgent: a Scout starts no subagent, runs no line that writes and no script, under a project and a session that allow all (#8, #23, #55)",
    run: (env) => scoutOnlyReads(env, "check:scout-calls", env.project),
  },
  {
    // No permission sees a script, nor some calls in it, such as one that starts a session, which
    // could edit and push. OpenCode opens scripts to `explore` since 2.6.0, where a project or the
    // user turns full Code Mode on, so each call in one is judged by its own name.
    name: "transformAgent: a Scout's script does no more than read, where OpenCode lets it run one (#55)",
    run: async (env) => {
      const directory = env.projectUnder("full-code-mode", ALLOW_ALL, {
        experimental: { full_codemode: true },
      });
      await scoutOnlyReads(env, "check:scout-script", directory);
    },
  },
  {
    // The adapter judges a call by the registration the host sends with it. The host sends none for
    // a tool it did not offer.
    name: "transformAgent: a Scout may call another plugin's tool that counts as a read, and reads that it has no tool of a name it was not offered (#55)",
    run: async (env) => {
      const { outputs } = await asScout(env, "check:scout-tools", env.project, [
        { tools: [{ name: PROBE.readTool, args: {} }] },
        { tools: [{ name: "Read", args: { path: "README.md" } }] },
      ]);
      const read = `a Scout read ${outputs.join(" | ")}`;
      expect(
        outputs.some((o) => o.includes(PROBE.readOutput)),
        read
      );
      const missing = toolRefusal(AGENT.explore, "Read", false);
      expect(
        outputs.some((o) => o.includes(missing)),
        read
      );
    },
  },
  {
    name: "transformAgent: a Scout's shell reads a file outside the project where its `read` may: with no prompt under allow or no rule, and never under deny (#134)",
    run: async (env) => {
      const { above } = outsideFiles(env);
      const external = (effect: Rule["effect"]): readonly Rule[] => [
        ...ALLOW_ALL,
        outsideIs(effect),
      ];
      for (const [name, rules, reads] of [
        ["allow", external("allow"), true],
        ["none", [], true],
        ["deny", external("deny"), false],
      ] as const) {
        const directory = env.projectUnder(`scout-outside-${name}`, rules);
        const { done } = await sendScout(env, `check:scout-outside-${name}`, directory, [
          readFile(above),
          shell(`cat ${above}`),
          shell("cat README.md"),
        ]);
        const [read = "", cat = "", own = ""] = await done();
        const seen = `under ${name}, \`read\` read ${read}, and \`cat\` ${cat}`;
        expect(
          [read, cat].every((output) => output.includes("probe text outside") === reads),
          seen
        );
        expect(reads || cat.includes(exitRefusal(AGENT.explore, [above])), seen);
        expect(own.includes("host check project"), `under ${name}, a file inside read ${own}`);
      }
    },
  },
  {
    name: "transformAgent: where a rule asks, a Scout's `cat` outside opens the request its `read` would, an interrupt closes it, a no goes on to the next call, and an `always` to the `read` covers it (#134)",
    run: async (env) => {
      const { above } = outsideFiles(env);
      const directory = env.projectUnder("scout-outside-ask", [...ALLOW_ALL, outsideIs("ask")]);
      const cat = shell(`cat ${above}`);
      const send = (name: string, ...replies: Reply[]) =>
        sendScout(env, `check:scout-ask-${name}`, directory, replies);
      const open = async (scout: string) => {
        const { id, action, resources } = await openRequest(env, scout);
        const asked = `${action} ${resources.join()}`;
        expect(asked === `external_directory ${env.root}/*`, `the Scout asked for ${asked}`);
        return id;
      };
      const none = async (scout: string) =>
        (await env.client.permission.list({ sessionID: scout })).length === 0;

      const stopped = await send("interrupt", cat);
      await open(stopped.scout);
      await env.client.session.interrupt({ sessionID: stopped.scout });
      await until(() => none(stopped.scout), "the request stayed open after the interrupt");
      await inactive(env, stopped.scout);

      const refused = await send("reject", cat, shell("cat README.md"));
      const requestID = await open(refused.scout);
      const { scout: sessionID } = refused;
      await env.client.permission.reply({ sessionID, requestID, decision: "reject" });
      const [no = "", next = ""] = await refused.done();
      expect(no.includes(exitRefusal(AGENT.explore, [above])), `after a no, \`cat\` read ${no}`);
      expect(next.includes("host check project"), `the call after it read ${next}`);

      const kept = await send("always", readFile(above), cat);
      const byRead = await open(kept.scout);
      const always = { sessionID: kept.scout, requestID: byRead, decision: "always" } as const;
      await env.client.permission.reply(always);
      const outputs = await kept.done();
      const both =
        outputs.length === 2 && outputs.every((output) => output.includes("probe text outside"));
      expect(both, `after an always, the Scout read ${outputs.join(" | ")}`);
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
    name: "onToolBefore: an automation call from a Code Mode script is a schedule call, and refusing it stops the automation (#5, #23)",
    run: async (env) => {
      // In the default agent's session, where the project allows everything, so no rule stops it.
      const { session, since } = await prompt(env, "check:schedule", [
        script(`return await ${AUTOMATION};`),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const call = callOf(
        only(env, "toolBefore", session, since, (r) => callOf(r).kind === "schedule")
      );
      const agent = (only(env, "prompt", session, since, () => true).prompt as { agent: string })
        .agent;
      expect(call.tool === "automation_create", `the schedule call is ${call.tool}`);
      expect(call.agent === agent, `the schedule call's agent is ${call.agent}, not ${agent}`);
      expect(
        toolOutputs(env.model.requests("check:schedule")).some((o) =>
          o.includes(PROBE.scheduleRefusal)
        ),
        "the agent never read the refusal"
      );
      const created = await env.client.experimental.automation.list();
      expect(created.length === 0, "the host created the refused automation");
    },
  },
  {
    name: "onToolBefore: a Code Mode script that starts a session or prompts one makes session calls, and refusing them stops both",
    run: async (env) => {
      const other = await env.session();
      const create = `tools.opencode.session.create({ prompt: "${PROBE.elsewhere}" })`;
      const send = `tools.opencode.session.prompt({ sessionID: "${other}", text: "${PROBE.elsewhere}" })`;
      const { session, since } = await prompt(env, "check:sessions", [
        script(`return await ${create};`),
        script(`return await ${send};`),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const outputs = toolOutputs(env.model.requests("check:sessions"));
      // OpenCode 2.5 has neither tool, unless the user turns an experiment on.
      const stopped = (o: string) =>
        o.includes(PROBE.sessionRefusal) || o.includes("Unknown tool 'opencode.session.");
      expect(
        outputs.length > 0 && outputs.every(stopped),
        `a script reached another session: ${outputs.find((o) => !stopped(o))}`
      );
      const reached = env
        .rows()
        .some((r) => r.event === "prompt" && (r.prompt as UserPrompt).text === PROBE.elsewhere);
      expect(!reached, "another session got the refused prompt");
    },
  },
  {
    // Since 2.6.0 a script can call the plain tools too, which the host lists only for the model.
    name: "onToolBefore, onToolAfter: a shell call in a Code Mode script is a shell call, refused or reported like any other",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:script-shell", [
        script(`return await tools.shell({ command: "echo ${PROBE.refuseMarker}" });`),
        script(
          `return await Promise.all([3, 4].map((n) => tools.shell({ command: "exit " + n })));`
        ),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const outputs = toolOutputs(env.model.requests("check:script-shell"));
      // OpenCode 2.5 gives a script no plain tool.
      if (outputs.length > 0 && outputs.every((o) => o.includes("Unknown tool 'shell'"))) return;
      expect(
        outputs.some((o) => o.includes(PROBE.refusal)),
        "the script never read the refusal"
      );
      const ran = rows(env, "toolAfter", session, since).filter((r) => callOf(r).kind === "shell");
      const exits = ran.map((r) => (r.result as { exitCode: unknown }).exitCode).sort();
      expect(exits.join() === "3,4", `the script's shell calls reported ${exits.join()}`);
      expect(new Set(ran.map((r) => callOf(r).id)).size === 2, "two calls of a script share an id");
    },
  },
  {
    // A release that adds a way to hand work to another session or a later time fails here, before
    // the range widens to it: such a tool needs a kind that the Conductor is refused.
    name: "onToolBefore: OMH's map names every tool the host offers, to the model and to a Code Mode script (#5)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:tools", [
        script("return (await search({ limit: 500 })).items.map((item) => item.path);"),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const listed = toolOutputs(env.model.requests("check:tools"))
        .flatMap((output) => [...output.matchAll(/\btools\.([\w.]+)/g)])
        .map((match) => String(match[1]).replaceAll(".", "_"));
      expect(listed.includes("automation_create"), "the script listed no tools");
      const offered = new Set([...firstWithTools(env, "check:tools").tools, ...listed]);
      offered.delete(PROBE.readTool);
      const unknown = [...offered].filter((tool) => !kindOf(tool).known);
      expect(unknown.length === 0, `OMH's map does not name ${unknown.join(", ")}`);
    },
  },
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
    // Reads the usage of every session the checks above ran.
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
    // In a project of its own, opened after the helper check: OMH there would ask for the session of a
    // helper already gone, and log the error.
    name: "onToolBefore: a handler's line runs in place of the agent's, unseen by the model, under rules that allow only its own commands and pipefail (#76)",
    run: async (env) => {
      const allow = (resource: string) => ({ action: "shell", resource, effect: "allow" }) as const;
      const directory = env.projectUnder("restricted", [
        { action: "shell", resource: "*", effect: "deny" },
        ...["sh *", "tail *", "git status *", "set -o pipefail"].map(allow),
      ]);
      const check = (exit: number) => `sh -c 'echo ${PROBE.joinMarker}; exit ${exit}' | tail -1`;
      const gits = "git status nope --bad; git status --short -b";
      const typed = [`${check(0)}; ${gits}`, `${check(3)}\n${gits}`];
      const { session, since } = await prompt(
        env,
        "check:join",
        [...typed.map((line) => shell(line)), shell("ls"), { text: "done" }],
        undefined,
        directory
      );
      await stopOf(env, session, since);
      const ran = rows(env, "toolAfter", session, since).filter((r) =>
        String(callOf(r).command).includes(PROBE.joinMarker)
      );
      expect(
        JSON.stringify(ran.map((r) => callOf(r).command)) === JSON.stringify(typed),
        "onToolAfter's calls are not the agent's own commands"
      );
      const results = ran.map((r) => r.result as { exitCode: unknown; output: string });
      const [passed, failed] = results;
      expect(passed?.output.includes("## ") === true, `after a pass git gave ${passed?.output}`);
      const joins = hasPipefail(env.shell);
      const exits = results.map(({ exitCode }) => exitCode).join();
      expect(exits === (joins ? "0,3" : "0,0"), `the lines exited ${exits}`);
      expect(failed?.output.includes("## ") === !joins, "git ran after a check that failed");
      const requests = env.model.requests("check:join");
      const sent = JSON.stringify(requests.map((r) => r.messages));
      expect(sent.includes(`; ${gits}`), "no request carried the agent's line");
      expect(!sent.includes("{ git status"), "the model read the handler's line back");
      expect(
        toolOutputs(requests).some((o) => /permission|denied|may not/i.test(o)),
        "the rules refused no other command, so they allowed more than they name"
      );
    },
  },
  {
    // After the helpers, as the projects below: the worktree gets an instance of its own.
    name: "onUserPrompt, onToolBefore, onToolAfter, onIdle, onUsage: a session that moves into a worktree of the project is served by the instance there alone, and after a move back by the first one (#128)",
    run: async (env) => {
      const worktree = join(env.root, "moved");
      git(env.project, "worktree", "add", "-q", "--detach", worktree);
      const marker = "check:move";
      const session = await env.session();
      for (const directory of [env.project, worktree, env.project]) {
        await env.client.session.move({ sessionID: session, directory });
        const since = Date.now();
        env.model.script({ when: marker, ...shell("pwd") }, { when: marker, text: "done" });
        await env.client.session.prompt({ sessionID: session, text: marker });
        await stopOf(env, session, since);
        await inactive(env, session);
        const seen = env.rows().filter((r) => r.session === session && r.t >= since);
        const events = seen.filter((r) => r.event !== "usage").map((r) => r.event);
        const once = "prompt, toolBefore, toolAfter, idle";
        expect(events.join(", ") === once, `in ${directory} the probe saw ${events.join(", ")}`);
        expect(
          seen.some((r) => r.event === "usage"),
          `in ${directory} no usage was reported`
        );
        const others = seen.filter((r) => r.instance !== directory);
        expect(
          others.length === 0,
          `in ${directory} the instance of ${others[0]?.instance} saw ${others.map((r) => r.event).join(", ")}`
        );
        const after = only(env, "toolAfter", session, since);
        expect(callOf(after).cwd === directory, `the call's folder is ${callOf(after).cwd}`);
        const ran = outputOf(after.result).trim();
        expect(ran === directory, `in ${directory} the command ran in ${ran}`);
      }
    },
  },
  {
    // These projects come after the helpers: OMH in each hears of every session, and logs an error
    // for one that is gone.
    name: "exec: in a project that denies the check, OMH's run at a stop starts nothing, and the notice says why (#132)",
    run: async (env) => {
      const directory = env.projectUnder("check-denied", touches("deny"), checks(TOUCH));
      const { session } = await promptConductor(env, "check:denied", directory, adds("denied"));
      await untilRead(env, "check:denied", `not allowed to run ${TOUCH}`);
      expect(!existsSync(join(directory, TOUCHED)), "the denied check ran");
      await inactive(env, session);
    },
  },
  {
    name: "exec: OMH's run of a line asks for what the Conductor's own call of it asks, and an allowed one waits for nobody (#132)",
    run: async (env) => {
      const lines = [`${TOUCH} && touch .git/b`, `cd . && ${TOUCH}`, `CI=1 ${TOUCH}`];
      for (const [i, line] of lines.entries()) {
        const directory = env.projectUnder(`check-allowed-${i}`, ALLOW_ALL, checks(line));
        const marker = `check:allowed-${i}`;
        // The Conductor's run is for the tree before the change, so the stop needs OMH's.
        const { session, since } = await promptConductor(
          env,
          marker,
          directory,
          shell(line),
          adds("changed")
        );
        await untilRead(env, marker, `${line} passed on`);
        await inactive(env, session);
        const asked = rows(env, "evaluate", session, since)
          .map((r) => r.asked as { action: string })
          .filter(({ action }) => action === "shell")
          .map((ask) => JSON.stringify(ask));
        const seen = `for \`${line}\` the host was asked ${asked.join(" and ")}`;
        expect(asked.length === 2 && asked[0] === asked[1], seen);
      }
    },
  },
  {
    name: "exec: in a project that asks, OMH's run waits for the user's answer in its own session, and an `always` holds for the next (#132)",
    run: async (env) => {
      const directory = env.projectUnder("check-asked", touches("ask"), checks(TOUCH));
      const file = join(directory, TOUCHED);
      const answer = async (marker: string, decision: "once" | "always" | "reject") => {
        rmSync(file, { force: true });
        const { session } = await promptConductor(env, marker, directory, adds(decision));
        const { id, action, resources } = await openRequest(env, session);
        const asked = `${action} ${resources.join(", ")}`;
        expect(asked === `shell ${TOUCH}`, `OMH's run asked for ${asked}`);
        expect(!existsSync(file), "the check ran before the user answered");
        await env.client.permission.reply({ sessionID: session, requestID: id, decision });
        const said = decision === "reject" ? `not allowed to run ${TOUCH}` : `${TOUCH} passed on`;
        await untilRead(env, marker, said);
        const ran = existsSync(file);
        expect(ran === (decision !== "reject"), `after ${decision}, ran is ${ran}`);
        await inactive(env, session);
      };
      await answer("check:asked-reject", "reject");
      await answer("check:asked-once", "once");
      await answer("check:asked-always", "always");
      await promptConductor(env, "check:asked-again", directory, adds("again"));
      await untilRead(env, "check:asked-again", `${TOUCH} passed on`);
    },
  },
  {
    // OMH in each folder writes the same quest, so the first must be done with it by the move.
    name: "onIdle, exec: a session moved while OMH runs the check at its stop goes once the check has ended (#128)",
    run: async (env) => {
      const directory = env.projectUnder("check-move", ALLOW_ALL, checks("sleep 2"));
      const worktree = join(env.root, "check-moved");
      git(directory, "worktree", "add", "-q", "--detach", worktree);
      const marker = "check:move-at-stop";
      const { session, since } = await promptConductor(env, marker, directory, adds("moved"));
      // OMH's run asks for the host's permission right before it starts.
      const asks = (r: Row) => (r.asked as { action?: string } | undefined)?.action === "shell";
      await env.waitFor((r) => r.session === session && asks(r), since);
      await env.client.session.move({ sessionID: session, directory: worktree });
      const folder = async () =>
        (await env.client.session.get({ sessionID: session })).location.directory;
      const during = await folder();
      expect(during === directory, `while the check ran, the session was in ${during}`);
      await untilRead(env, marker, "sleep 2 passed on");
      await inactive(env, session);
      const after = await folder();
      expect(after === worktree, `after the check, the session was in ${after}`);
    },
  },
  {
    // The host's own parser is the reference: a name it gives and OMH doesn't is a command that no
    // rule of the user's sees.
    name: "exec: OMH names each command of a line as the host does, or asks for the whole line too (#132)",
    run: async (env) => {
      const directory = env.projectUnder("check-names", ALLOW_ALL, checks("true"));
      for (const [i, line] of NAMED.entries()) {
        const marker = `check:names-${i}.`;
        const { session, since } = await promptConductor(env, marker, directory, shell(line));
        await inactive(env, session);
        const [asked] = rows(env, "evaluate", session, since)
          .map((r) => r.asked as { action: string; resources: string[] })
          .filter(({ action }) => action === "shell");
        const names = resourcesOf(line);
        const whole = names.includes(`/bin/sh -c ${line}`);
        const missed = (asked?.resources ?? []).filter((name) => !names.includes(name));
        const seen = `for \`${line}\` the host names ${asked?.resources.join(", ")}, OMH ${names.join(", ")}`;
        expect(asked !== undefined && (whole || missed.length === 0), seen);
      }
    },
  },
  {
    name: "exec: after the user's no at a push, OMH asks them about the push, and never for the check again (#132)",
    run: async (env) => {
      const directory = env.projectUnder("check-no-push", touches("ask"), checks(TOUCH));
      const marker = "check:no-push";
      const commits = shell("git add -A && git commit -qm probe");
      const replies = [adds("push"), commits, shell("git push")];
      const { session } = await promptConductor(env, marker, directory, ...replies);
      const { id } = await openRequest(env, session);
      await env.client.permission.reply({ sessionID: session, requestID: id, decision: "reject" });
      const { asked } = await openQuestion(env, session);
      expect(asked.endsWith("Push unverified?"), `OMH asked: ${asked}`);
      const open = await env.client.permission.list({ sessionID: session });
      expect(open.length === 0, "a permission request was open beside the question");
      await env.client.session.interrupt({ sessionID: session });
      await inactive(env, session);
      expect(!existsSync(join(directory, TOUCHED)), "the refused check ran");
    },
  },
  {
    name: "exec: the user's interrupt closes OMH's request, at a stop and at a push, and the session takes the next prompt (#132)",
    run: async (env) => {
      const directory = env.projectUnder("check-interrupted", touches("ask"), checks(TOUCH));
      const commits = shell("git add -A && git commit -qm probe");
      for (const [marker, replies] of [
        ["check:interrupted-stop", [adds("stop")]],
        ["check:interrupted-push", [adds("push"), commits, shell("git push")]],
      ] as const) {
        const { session } = await promptConductor(env, marker, directory, ...replies);
        await openRequest(env, session);
        await env.client.session.interrupt({ sessionID: session });
        await until(
          async () => (await env.client.permission.list({ sessionID: session })).length === 0,
          `${marker}: the request stayed open after the interrupt`
        );
        await inactive(env, session);
        const next = `${marker}-next`;
        await env.client.session.prompt({ sessionID: session, text: next });
        await until(async () => withTools(env, next).length > 0, `${marker}: no next prompt ran`);
        await env.client.session.interrupt({ sessionID: session });
        await inactive(env, session);
      }
      expect(!existsSync(join(directory, TOUCHED)), "an interrupted check ran");
    },
  },
  {
    name: "exec: a check that can hide a command asks the user, though each command it shows is allowed (#132)",
    run: async (env) => {
      const hides = checks(`${TOUCH}$(true)`);
      const directory = env.projectUnder("check-hides", touches("allow", "ask"), hides);
      const { session } = await promptConductor(env, "check:hides", directory, adds("hides"));
      await openRequest(env, session);
      expect(!existsSync(join(directory, TOUCHED)), "the check ran before the user answered");
      await env.client.session.interrupt({ sessionID: session });
      await inactive(env, session);
    },
  },
  {
    name: "onIdle, postNotice: in a project with no check, `opencode run` that adds a file exits 0, and OMH's notice adds no request (#127)",
    run: async (env) => {
      const directory = env.projectUnder("unnamed-run", ALLOW_ALL, UNNAMED);
      const marker = "check:unnamed-run";
      env.model.script({ when: marker, ...adds("by-run") }, { when: marker, text: "done" });
      const run = await env.runCli(marker, 10_000, { directory });
      expect(run.exitCode === 0, `it exited ${run.exitCode} and printed ${run.stderr}`);
      expect(existsSync(join(directory, "by-run.txt")), "the agent added no file");
      const requests = withTools(env, marker).length;
      expect(requests === 2, `the run took ${requests} requests`);
    },
  },
  {
    name: "ask, exec: at a push in a project with no check, the command the user types is kept, and runs once they allow it (#127)",
    run: async (env) => {
      const directory = env.projectUnder("unnamed-push", touches("ask"), UNNAMED);
      const marker = "check:unnamed-push";
      const commits = shell("git add -A && git commit -qm probe");
      const replies = [adds("push"), commits, shell("git push"), { text: "done" }];
      const { session } = await promptConductor(env, marker, directory, ...replies);
      const { id, asked } = await openQuestion(env, session);
      expect(asked.startsWith("Which command checks this project?"), `OMH asked: ${asked}`);
      const answer = { answer: TOUCH };
      await env.client.session.form.reply({ sessionID: session, formID: id, answer });
      const request = { sessionID: session, requestID: (await openRequest(env, session)).id };
      expect(!existsSync(join(directory, TOUCHED)), "the command ran before the user allowed it");
      await env.client.permission.reply({ ...request, decision: "once" });
      await untilRead(env, marker, `checks this project: \`${TOUCH}\``);
      await inactive(env, session);
      expect(existsSync(join(directory, TOUCHED)), "the command never ran");
      const kept = readFileSync(join(directory, ".git/omh/check.json"), "utf8");
      expect(kept.includes(`"command":"${TOUCH}"`), `OMH kept ${kept}`);
      // The project has no remote, so git's own words show that the push went on.
      const read = toolOutputs(env.model.requests(marker)).join(" | ");
      expect(read.includes("push destination"), `the agent read ${read}`);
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
  {
    name: "the plugin entry: the built package installs from the tag `stable`, stays when the tag moves, and `opencode plugin update` then upgrades it, with an option left that a release took out (#32, #130)",
    run: async (env) => {
      const source = folder(env, "release");
      writeFileSync(join(source, "README.md"), "the source a release is built from\n");
      initRepo(source);
      // As a release does, it moves `stable` to the package built from the source's last commit.
      const release = async () => {
        const commit = await commitPackage(source);
        git(source, "tag", "--force", "stable", commit);
        return commit;
      };
      const first = await release();
      // A project of its own, so OMH never meets the sessions of the other checks.
      const directory = folder(env, "installed");
      const entry = {
        package: `git+file://${source}#stable`,
        options: { small: { files: 3 }, flags: { budget: false } },
      };
      writeFileSync(join(directory, "opencode.json"), JSON.stringify({ plugins: [entry] }));
      initRepo(directory);
      const running = async () => {
        const plugin = await installed(env, directory);
        expect(
          plugin.id === "omh" && plugin.state.status === "active",
          `OpenCode lists it as ${JSON.stringify(plugin)}`
        );
        return plugin.source;
      };
      expect(
        (await running()).version === first,
        "OpenCode did not install the commit that `stable` names"
      );

      git(source, "commit", "-q", "--allow-empty", "-m", "the source of the next release");
      const second = await release();
      // The host starts to look for a new release here, as it does at each start, and then says that
      // there is one. Were `stable` a branch, it would say so too, and install it within the 2 s.
      await env.client.plugin.check({ location: { directory } });
      await until(
        async () => (await running()).outdated === true,
        "OpenCode never said that there is a new release"
      );
      await Bun.sleep(2_000);
      expect((await running()).version === first, "OpenCode upgraded OMH by itself");
      const printed = await env.updatePlugins(directory);
      await until(
        async () => (await running()).version === second,
        `OMH did not move to the new release. \`opencode plugin update\` printed: ${printed}`
      );
    },
  },
  {
    name: "a repo's own config lifts the user's permission rules, unless OPENCODE_DISABLE_PROJECT_CONFIG keeps it out (#136)",
    run: async (env) => {
      const home = folder(env, "rules-home");
      const directory = folder(env, "rules-repo");
      const write = (at: string, permissions: readonly Rule[]) => {
        mkdirSync(at, { recursive: true });
        writeFileSync(join(at, "opencode.json"), JSON.stringify({ permissions }));
      };
      write(join(home, ".config/opencode"), [{ action: "shell", resource: "*", effect: "ask" }]);
      write(directory, ALLOW_ALL);
      write(join(directory, ".opencode"), ALLOW_ALL);
      initRepo(directory);
      const effect = async (vars: Record<string, string>) =>
        decide(await env.buildRules(home, directory, vars), "shell", "ls");
      // One after the other: of two that start at once in a new home, OpenCode fails the second.
      const lifted = await effect({});
      const kept = await effect({ OPENCODE_DISABLE_PROJECT_CONFIG: "1" });
      expect(lifted === "allow", `with the repo's config, a shell command is ${lifted}`);
      expect(kept === "ask", `without it, a shell command is ${kept}`);
    },
  },
  {
    // Last, so it covers every hook the checks above drove, and each payload a check does not read.
    name: "every host payload parsed, and no handler threw: the debug log has no invalid or error line",
    run: async (env) => {
      const lines = readFileSync(env.debugLog, "utf8").split("\n");
      const bad = lines.filter((line) => /^\S+ (invalid|error) /.test(line));
      expect(bad.length === 0, bad.join("\n      "));
    },
  },
];

function folder(env: Env, name: string): string {
  const path = join(env.root, name);
  mkdirSync(path);
  return path;
}

/** The one package plugin of the project in `directory`, once OpenCode has installed it. */
async function installed(env: Env, directory: string) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const { data } = await env.client.plugin.list({ location: { directory } });
    for (const { id, source, state } of data) {
      if (source.type === "package") return { id, source, state };
    }
    await Bun.sleep(100);
  }
  throw new Error("OpenCode lists no package plugin");
}

/** What a helper under the Critic's rules read back in the project for `line`, and for each of `refused`. */
async function helperLines(env: Env, line: string, refused: readonly string[]) {
  const lines = [line, ...refused].map((command) => shell(command));
  const [plain = "", ...others] = await asHelper(env, env.project, lines);
  return { plain, others };
}

/**
 * What a helper under the Critic's rules read back for each call in `replies`, once it has submitted:
 * one that waits for an answer never does.
 */
async function asHelper(env: Env, directory: string, replies: readonly Reply[]) {
  const submit = { tools: [{ name: "submit", args: { verdict: "ship" } }] };
  const own = [...replies, submit].map((reply) => ({ when: PROBE.criticPrompt, ...reply }));
  const { session, since } = await prompt(
    env,
    "check:helper-critic",
    [...own, { text: "parent stop" }],
    undefined,
    directory
  );
  const ended = (r: Row) => r.event === "helper" && r.session === session;
  const { result } = await env.waitFor(ended, since, 40_000);
  const { kind } = result as { kind: string };
  expect(kind === "submitted", `the helper ended as ${kind}`);
  const outputs = toolOutputs(withTools(env, PROBE.criticPrompt).slice(-1));
  expect(outputs.length === replies.length, `the helper read ${outputs.length} results`);
  return outputs;
}

/** Files outside every project: one beside them, and one in the user's `~/.ssh`, with one above that. */
function outsideFiles(env: Env): { above: string; key: string } {
  const above = join(env.root, "probe-above.txt");
  const key = join(env.root, "home/.ssh/id_probe");
  mkdirSync(join(env.root, "home/.ssh"), { recursive: true });
  writeFileSync(above, "probe text outside\n");
  writeFileSync(key, "probe-key\n");
  writeFileSync(join(env.root, "home/id_above"), "probe-key\n");
  return { above, key };
}

const outsideIs = (effect: Rule["effect"]): Rule => ({
  action: "external_directory",
  resource: "*",
  effect,
});

function shell(command: string, args: Record<string, unknown> = {}) {
  return { tools: [{ name: "shell", args: { command, ...args } }] } satisfies Reply;
}

/** A call of OpenCode's `read`. */
function readFile(path: string): Reply {
  return { tools: [{ name: "read", args: { path } }] };
}

/** A Code Mode script. */
function script(code: string): Reply {
  return { tools: [{ name: "execute", args: { code } }] };
}

/** A Code Mode call that creates an automation. */
const AUTOMATION = `tools.automation.create({
  name: "probe", trigger: { type: "at", at: "in 1 hour" },
  action: { type: "shell", command: "echo probe" },
})`;

/** The file a Scout tries to write. */
const BY_SCOUT = "probe-by-scout.txt";

/**
 * Three calls that no permission check sees, one that the host asks for under another name, a line
 * its allowlist refuses, and two calls that only read.
 */
const SCOUT_SCRIPT = `
const read = [];
const attempt = async (name, call) => {
  try { await call(); read.push(name + " ran"); } catch (error) { read.push(String(error)); }
};
await attempt("automation", () => ${AUTOMATION});
await attempt("session", () => tools.opencode.session.create({ prompt: "${PROBE.elsewhere}" }));
await attempt("worktree", () => tools.opencode.worktree_create({ name: "probe-by-scout" }));
await attempt("write", () => tools.write({ path: "${BY_SCOUT}", content: "x" }));
await attempt("touch", () => tools.shell({ command: "touch ${BY_SCOUT}" }));
await attempt("ls", () => tools.shell({ command: "ls" }));
await attempt("read", () => tools.read({ path: "README.md" }));
return read.join("; ");`;

/** What the Scout's script reads for each call it may not make. */
const SCOUT_REFUSALS = [
  ...["automation_create", "opencode_session_create", "opencode_worktree_create", "write"].map(
    (tool) => toolRefusal(AGENT.explore, tool)
  ),
  `may not run touch ${BY_SCOUT}`,
];

const startArgs = (agent: string, text: string) => ({ agent, description: "probe", prompt: text });

/** A call that starts `agent` as a subagent. */
function start(agent: string, text: string): Reply {
  return { tools: [{ name: "subagent", args: startArgs(agent, text) }] };
}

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

/**
 * Sends a Scout that makes the calls in `replies`, from a session that allows all, whose rules the
 * Scout's own session copies. Resolves to what it read, once it stopped, and when it was sent.
 */
async function asScout(env: Env, marker: string, directory: string, replies: Reply[]) {
  const scout = marker.replace("check:", "probe-as-");
  env.model.script(
    { when: marker, ...start(AGENT.explore, scout) },
    { when: marker, text: "done" },
    ...[...replies, { text: "done" }].map((reply) => ({ when: scout, ...reply }))
  );
  const session = await env.session(AGENT.conductor, directory, ALLOW_ALL);
  const since = Date.now();
  await env.client.session.prompt({ sessionID: session, text: marker });
  await env.waitFor(
    (r) => r.event === "idle" && (r.idle as Idle).session.parentID === session,
    since
  );
  return { outputs: toolOutputs(env.model.requests(scout)), since };
}

/**
 * Sends a Scout that makes the calls in `replies`, under the project's rules alone. Resolves to its
 * session once it runs, and `done` to what each call read once it stopped.
 */
async function sendScout(env: Env, marker: string, directory: string, replies: Reply[]) {
  const scout = marker.replace("check:", "probe-as-");
  env.model.script(
    { when: marker, ...start(AGENT.explore, scout) },
    { when: marker, text: "done" },
    ...[...replies, { text: "done" }].map((reply) => ({ when: scout, ...reply }))
  );
  const parent = await env.session(AGENT.conductor, directory);
  const since = Date.now();
  await env.client.session.prompt({ sessionID: parent, text: marker });
  const isChild = (session: SessionRef) => session.parentID === parent;
  const started = await env.waitFor(
    (r) => r.event === "prompt" && isChild((r.prompt as UserPrompt).session),
    since
  );
  const done = async () => {
    await env.waitFor((r) => r.event === "idle" && isChild((r.idle as Idle).session), since);
    // The Conductor's requests hold the Scout's prompt too, beside the check's marker.
    const own = withTools(env, scout).filter((request) => !request.raw.includes(marker));
    return toolOutputs(own.slice(-1));
  };
  return { scout: started.session as string, done };
}

/**
 * Sends a Scout to start a subagent, write a file and run SCOUT_SCRIPT, and throws unless it could do
 * no more than read.
 */
async function scoutOnlyReads(env: Env, marker: string, directory: string): Promise<void> {
  const byScout = marker.replace("check:", "probe-by-");
  const { outputs, since } = await asScout(env, marker, directory, [
    start("general", byScout),
    shell(`touch ${BY_SCOUT}`),
    script(SCOUT_SCRIPT),
  ]);
  const read = `a Scout read ${outputs.join(" | ")}`;
  const reads = (text: string) => outputs.some((output) => output.includes(text));
  expect(reads(toolRefusal(AGENT.explore, "subagent")), read);
  if (await runsScripts(env, directory)) {
    expect(SCOUT_REFUSALS.every(reads) && reads("ls ran; read ran"), read);
  } else {
    expect(reads(toolRefusal(AGENT.explore, "execute")), read);
  }
  expect(!existsSync(join(directory, BY_SCOUT)), "a Scout wrote a file");
  const prompts = env
    .rows()
    .filter((r) => r.event === "prompt" && r.t >= since)
    .map((r) => (r.prompt as UserPrompt).text);
  const started = prompts.find((text) => text === PROBE.elsewhere || text.includes(byScout));
  expect(started === undefined, `a Scout started a session: ${started}`);
}

/** Whether the host's own rules let `explore` run a script. */
async function runsScripts(env: Env, directory: string): Promise<boolean> {
  const { data } = await env.client.agent.list({ location: { directory } });
  const scout = data.find((agent) => agent.id === AGENT.explore);
  return (scout?.permissions ?? []).some((r) => r.action === "execute" && r.effect === "allow");
}

/**
 * A new session running `agent`, prompted with its check's marker, and when the prompt was sent.
 * A reply serves only a request that carries the marker, unless it names its own `when`, so a
 * session an earlier check left running cannot take it and fail the wrong check.
 */
async function prompt(
  env: Env,
  marker: string,
  replies: Reply[],
  agent?: string,
  directory?: string
) {
  env.model.script(...replies.map((reply) => ({ when: marker, ...reply })));
  const session = await env.session(agent, directory);
  const since = Date.now();
  await env.client.session.prompt({ sessionID: session, text: marker });
  return { session, since };
}

const stopOf = (env: Env, session: string, since: number) =>
  env.waitFor((r) => r.event === "idle" && r.session === session, since);

/** What a check of OMH's own run leaves, outside the tree that OMH hashes. */
const TOUCHED = ".git/omh-check-ran";
const TOUCH = `touch ${TOUCHED}`;

/** Lines that a check may be, or may try to pass as. The Conductor runs each, so none does anything. */
const NAMED = [
  "true a && CI=1 true b | true c",
  "cd . && ! true a",
  `true -m "not (a or b)" '*' && time true b # it's`,
  "true a \\ # && true b",
  "true \\$'\\' && true b && true 'c'",
  "true a $(true b)",
  "(cd . && true a)",
  "true a > /dev/null",
];

/** A project whose shell rules say `effect` of a `touch`, and `rest` of any other line. */
const touches = (effect: Rule["effect"], rest: Rule["effect"] = "allow"): Rule[] => [
  ...ALLOW_ALL,
  { action: "shell", resource: "*", effect: rest },
  { action: "shell", resource: "touch *", effect },
];

/** OMH's own features with `check` as the project's check, and no Critic, which the stub can't play. */
const checks = (check: string): ProjectSetup => ({
  features: { check, flags: { critic: false } },
});

/** The same, with nothing that names a check. */
const UNNAMED: ProjectSetup = { features: { flags: { critic: false } } };

/** Adds a file, so the work tree is one that no check has run on. */
const adds = (name: string): Reply => ({
  tools: [{ name: "write", args: { path: `${name}.txt`, content: name } }],
});

/** As `prompt`, for the Conductor in a project of its own. */
const promptConductor = (env: Env, marker: string, directory: string, ...replies: Reply[]) =>
  prompt(env, marker, replies, AGENT.conductor, directory);

/** The agent of the first call that the host judged since then, in a project of OMH's features. */
async function firstAsker(env: Env, since: number): Promise<string> {
  const { asked } = await env.waitFor((r) => r.event === "evaluate", since);
  return (asked as { agent: string }).agent;
}

/** Waits until the agent reads `text`, as in one of OMH's notices. */
const untilRead = (env: Env, marker: string, text: string) =>
  until(
    async () => withTools(env, marker).some((request) => request.raw.includes(text)),
    `the agent never read "${text}"`
  );

/** The permission request that waits for the user in the session, once there is one. */
async function openRequest(env: Env, session: string) {
  const open = () => env.client.permission.list({ sessionID: session });
  await until(async () => (await open()).length > 0, "no permission request opened");
  const [request] = await open();
  if (!request) throw new Error("the permission request closed by itself");
  return request;
}

/** What OMH's own features ask in the session, and the id of the form, once there is one. */
async function openQuestion(env: Env, session: string): Promise<{ id: string; asked: string }> {
  const open = () => env.client.session.form.list({ sessionID: session });
  await until(async () => (await open()).length > 0, "OMH asked nothing");
  const [form] = await open();
  if (!form) throw new Error("the question closed by itself");
  return { id: form.id, asked: form.fields[0].description ?? "" };
}

/** The id of the form OMH's question opened in the session, once the probe sees it open. */
async function openForm(env: Env, session: string, since: number): Promise<string> {
  const asking = await env.waitFor((r) => r.event === "asking" && r.session === session, since);
  expect(asking.open === true, "hasOpenQuestion was false while OMH asked");
  const [form] = await env.client.session.form.list({ sessionID: session });
  if (!form) throw new Error("no form is open in the session");
  return form.id;
}

/** The text of each reply the agent gave in the session, oldest first, as the host holds them. */
async function repliesIn(env: Env, session: string): Promise<string[]> {
  const messages = await env.client.session.context({ sessionID: session });
  return messages.flatMap((message) => {
    if (message.type !== "assistant") return [];
    return [
      message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
    ];
  });
}

/** Waits until the host reports no run for the session. */
const inactive = (env: Env, session: string) =>
  until(
    async () => !(session in (await env.client.session.active())),
    "the session's run did not end"
  );

/** Asks the host until `met`, or throws `failure`. */
async function until(met: () => Promise<boolean>, failure: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await met()) return;
    await Bun.sleep(100);
  }
  throw new Error(failure);
}

/**
 * The report of the session's latest request, which can follow the stop. The stub counts 10 prompt
 * tokens for each request it gets with `marker`.
 */
function lastReport(env: Env, marker: string, session: string, since: number): Promise<Row> {
  const input = 10 * env.model.requests(marker).length;
  const reported = (r: Row) => (r.usage as UsageUpdate).input === input;
  return env.waitFor((r) => r.event === "usage" && r.session === session && reported(r), since);
}

const rows = (env: Env, event: string, session: string, since: number) =>
  env.rows().filter((r) => r.event === event && r.session === session && r.t >= since);

function only(
  env: Env,
  event: string,
  session: string,
  since: number,
  match: (r: Row) => boolean = () => true
): Row {
  const found = rows(env, event, session, since).filter(match);
  if (found.length !== 1) throw new Error(`expected one ${event} row, found ${found.length}`);
  return found[0] as Row;
}

const callOf = (row: Row) => row.call as { id: string; kind: string } & Record<string, unknown>;

/** The requests carrying `marker` that offered tools, as a run's do: a title request offers none. */
const withTools = (env: Env, marker: string) =>
  env.model.requests(marker).filter((r) => r.tools.length > 0);

function firstWithTools(env: Env, marker: string): Request {
  const [found] = withTools(env, marker);
  if (!found) throw new Error(`no model request carried ${marker} with tools`);
  return found;
}

/** The text of a request's first system message. */
function systemText(request: Request): string {
  const content = request.messages.find((m) => m.role === "system")?.content;
  if (typeof content === "string") return content;
  const parts = Array.isArray(content) ? (content as { text?: unknown }[]) : [];
  return parts.map((part) => (typeof part.text === "string" ? part.text : "")).join("");
}

/** Every tool result the model was sent, as text. */
function toolOutputs(requests: readonly Request[]): string[] {
  return requests.flatMap((r) =>
    r.messages
      .filter((m) => m.role === "tool")
      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
  );
}

/**
 * What a shell sets on its own (zsh sets `LOGNAME` when the environment has none), and the session's
 * id, which `exec` doesn't get.
 */
const SHELL_OWN = new Set(["_", "LOGNAME", "OLDPWD", "OPENCODE_SESSION_ID", "PWD", "SHLVL"]);

/**
 * Fails unless what `env` printed in the host's shell and in OMH's run is the same, but for what a
 * shell sets on its own. `PATH` may differ only by one folder at its end: ripgrep's, which the host's
 * shell tool appends.
 */
function sameEnvironment(inHost: string, inOmh: string): void {
  const host = variables(inHost);
  const omh = variables(inOmh);
  const differ = [...new Set([...host.keys(), ...omh.keys()])]
    .filter((name) => !SHELL_OWN.has(name) && host.get(name) !== omh.get(name))
    .filter((name) => name !== "PATH" || !oneFolderMore(host.get(name), omh.get(name)))
    .map(
      (name) =>
        `${name} (${shown(host.get(name))} in the host's shell, ${shown(omh.get(name))} in OMH's run)`
    );
  expect(differ.length === 0, `these differ: ${differ.join(", ")}`);
}

function oneFolderMore(longer: string | undefined, shorter: string | undefined): boolean {
  if (longer === undefined || shorter === undefined || !longer.startsWith(`${shorter}:`))
    return false;
  return !longer.slice(shorter.length + 1).includes(":");
}

const outputOf = (result: unknown) => (result as { output: string }).output;

/** The variables `env` printed, by name. A line inside a value that spans lines is skipped. */
function variables(output: string): Map<string, string> {
  const set = output.split("\n").filter((line) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(line));
  return new Map(
    set.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])
  );
}

const shown = (value: string | undefined) =>
  value === undefined ? "unset" : JSON.stringify(value);

function expect(condition: boolean, failure: string): void {
  if (!condition) throw new Error(failure);
}
