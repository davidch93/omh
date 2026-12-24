// A session's tool calls, before and after they run.
import { existsSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { hasPipefail, PIPEFAIL } from "../../src/hooks/tools";
import { type Check, expect } from "../check";
import { inactive, openRequest, prompt, stopOf } from "../drive";
import { PROBE, type Row } from "../probe";
import { shell } from "../replies";
import { callOf, only, rows, toolOutputs, withTools } from "../seen";
import { ALLOW_ALL } from "../server";

export const CALLS: readonly Check[] = [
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
    // So only the run's end tells OMH that the call is no longer at work.
    name: "onRunEnd, onToolAfter, onIdle: a call whose permission the user rejects ends its run, with no result and no stop (#163)",
    run: async (env) => {
      const asks = { action: "shell", resource: "touch *", effect: "ask" } as const;
      const directory = env.projectUnder("rejected", [...ALLOW_ALL, asks]);
      const replies = [shell("touch probe-rejected.txt"), { text: "done" }];
      const { session, since } = await prompt(env, "check:rejected", replies, "build", directory);
      const { id } = await openRequest(env, session);
      expect(rows(env, "runEnd", session, since).length === 0, "the run ended before the answer");
      await env.client.permission.reply({ sessionID: session, requestID: id, decision: "reject" });
      await env.waitFor((r) => r.event === "runEnd" && r.session === session, since);
      await inactive(env, session);
      const seen = ["toolBefore", "toolAfter", "idle"].map(
        (event) => rows(env, event, session, since).length
      );
      expect(seen.join() === "1,0,0", `calls, results and stops were ${seen.join()}`);
    },
  },
];
