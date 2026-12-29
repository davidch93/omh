import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { keepCheck, keptFile, readKept } from "../gate/kept-check";
import { receipts } from "../gate/receipts";
import type { Unsettled } from "../graph/types";
import { AGENT, type Answer } from "../host/types";
import { start } from "../plugin";
import { report } from "../report/report";
import {
  callsTo,
  createFakeHost,
  type FakeScripts,
  gitRepo,
  linkedWorktree,
  ran,
  rowsOf,
  type Started,
  shell,
  treeOf,
  userPrompt,
} from "../testing";
import {
  allowed,
  answers,
  bothWaiting,
  CHECK,
  commit,
  headOf,
  notices,
  questing,
  rules,
  steps,
  verdicts,
} from "../testing/ship";
import { shipGuard } from "./guard";
import { checkPassed, runningCheck, uncheckedPush } from "./notices";

describe("a push that nothing has run the check for", () => {
  const push = (omh: Started) => ran(omh, shell(omh, "git push"));
  /** A quest with a commit nothing has checked. OMH's run of the check is `exec`. */
  const unchecked = (exec: NonNullable<FakeScripts["exec"]>, uncommitted = {}) =>
    questing({ script: { ask: () => ({ kind: "option", id: "push" }), exec } }, uncommitted);
  const write = (dir: string, file: string) => writeFile(join(dir, file), `${randomUUID()}\n`);
  const PASSES = { exitCode: 0 };

  test("waits while OMH runs it once, and goes out on its pass", async () => {
    await using omh = await unchecked(() => PASSES);
    const tree = await headOf(omh);

    expect(await push(omh)).toEqual(allowed);

    expect(omh.driver.calls.map((call) => call.method)).toEqual([
      "postNotice",
      "exec",
      "postNotice",
    ]);
    expect(notices(omh)).toEqual([
      runningCheck(CHECK, tree),
      checkPassed({ command: CHECK, tree }),
    ]);
    expect((await omh.rows()).slice(1)).toMatchObject([
      { kind: "receipt", by: "omh", exit: 0, tree, counted: true },
      { kind: "ship", verdict: "ok", tree },
    ]);
    expect((await omh.ctx.runner.read("s1"))?.shippedTree).toBe(tree);
  });

  test("is refused with the output when the check fails, and pushed again asks the user without a run", async () => {
    await using omh = await unchecked(() => ({ exitCode: 1, output: "(fail) adds\n1 fail\n" }));

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(
        /^OMH ran .+ OMH then asks them\..+\n\| \(fail\) adds\n\| 1 fail\n/s
      ),
    });
    expect(notices(omh)).toEqual([runningCheck(CHECK, await headOf(omh))]);
    expect(await push(omh)).toEqual(allowed);

    expect(callsTo(omh, "exec")).toHaveLength(1);
    expect(await rowsOf(omh, "ship")).toMatchObject([
      { verdict: "refused", rule: "red" },
      {
        verdict: "confirmed",
        rule: "red",
        reason: expect.stringContaining("1 fail. Push anyway?"),
      },
    ]);
  });

  test("is refused when the check does not finish, and pushed again asks the user, saying so", async () => {
    await using omh = await unchecked((_, { timeoutMs }) => ({
      ms: timeoutMs + 1,
      output: "3 pass\n",
    }));

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(
        /, and it did not finish\..+ OMH then asks them\..+\n\| 3 pass\n/s
      ),
    });
    expect(await push(omh)).toEqual(allowed);

    expect(callsTo(omh, "exec")).toHaveLength(1);
    expect(await rowsOf(omh, "ship")).toMatchObject([
      { verdict: "refused", rule: "red" },
      {
        verdict: "confirmed",
        rule: "red",
        reason: expect.stringMatching(/^The check did not finish on .+: 3 pass\. Push anyway\?$/),
      },
    ]);
  });

  test("asks the user in the same call when OMH may not run the check, and says that nothing checked it", async () => {
    await using omh = await unchecked(() => ({ refused: true }));

    expect(await push(omh)).toEqual(allowed);

    const { calls } = omh.driver;
    expect(calls.map((call) => call.method)).toEqual(["postNotice", "exec", "postNotice", "ask"]);
    expect(calls[2]?.args[1]).toEqual(uncheckedPush({ kind: "refused", check: CHECK }));
    expect((await omh.rows()).slice(1)).toMatchObject([
      { kind: "ship", verdict: "confirmed", rule: "no-receipt" },
    ]);
  });

  test("asks the user in the same call when something else moved the files in both of OMH's runs, and says so", async () => {
    await using omh = await unchecked(async (_, { cwd }) => {
      await ran(omh, shell(omh, "make", { session: { id: "s2" } }));
      await write(cwd, "a.ts");
      return PASSES;
    }, {});
    // Told of the file once, so only the run is left to settle.
    await push(omh);
    await push(omh);

    const moved: Unsettled = { kind: "moved", check: CHECK, tree: "any", files: ["a.ts"] };
    expect(notices(omh).filter(({ label }) => label.includes("✓"))).toEqual([]);
    expect(notices(omh).at(-1)).toEqual(uncheckedPush(moved));
    expect(callsTo(omh, "ask")).toHaveLength(1);
    expect(await rules(omh)).toEqual(["uncommitted", "no-receipt"]);
    expect(await verdicts(omh)).toEqual(["refused", "confirmed"]);
  });

  test.each([
    ["passed", { exitCode: 0 }, 0],
    ["failed", { exitCode: 1, output: "1 fail\n" }, 1],
  ])(
    "gets no word that nothing checked it, when the Conductor's own run %s while OMH's was refused",
    async (_, result, questions) => {
      await using omh = await unchecked(async () => {
        await ran(omh, shell(omh, CHECK), result);
        return { refused: true };
      });

      expect(await push(omh)).toEqual(allowed);

      expect(omh.driver.calls.filter((call) => call.method === "postNotice")).toHaveLength(1);
      expect(callsTo(omh, "ask")).toHaveLength(questions);
    }
  );

  test("that OMH may not run goes out unasked once the Conductor's own run passed", async () => {
    await using omh = await unchecked(() => ({ refused: true }));
    omh.driver.script.ask = () => ({ kind: "option", id: "cancel" });
    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("They chose not to push."),
    });
    await ran(omh, shell(omh, CHECK));

    expect(await push(omh)).toEqual(allowed);
    expect(callsTo(omh, "ask")).toHaveLength(1);
    expect(callsTo(omh, "exec")).toHaveLength(1);
  });

  test("is judged as the same push when it comes back behind env", async () => {
    await using omh = await unchecked(() => ({ exitCode: 1, output: "1 fail\n" }));

    expect(await push(omh)).toMatchObject({ kind: "refused" });
    expect(await ran(omh, shell(omh, "env -u A git push"))).toEqual(allowed);

    expect(await rowsOf(omh, "ship")).toMatchObject([
      { verdict: "refused", rule: "red" },
      { verdict: "confirmed", reason: expect.stringContaining("1 fail. Push anyway?") },
    ]);
  });

  test("asks about the user's earlier file in the same call, once the check has passed", async () => {
    await using omh = await unchecked(() => PASSES, { "notes.md": "mine\n" });

    expect(await push(omh)).toEqual(allowed);

    expect(steps(omh.driver)).toEqual(["exec", "ask"]);
    expect(await rowsOf(omh, "ship")).toMatchObject([
      { verdict: "confirmed", rule: "uncommitted", reason: expect.stringContaining("notes.md") },
    ]);
  });

  test("is refused over a file the passing check wrote, and pushed again asks without a run", async () => {
    await using omh = await unchecked(async (_, { cwd }) => {
      await write(cwd, "coverage.xml");
      return PASSES;
    });

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(" leaves out coverage.xml."),
    });
    // The pass speaks for the tree that the run left, and not for the commit.
    const left = await treeOf(omh.repo.path);
    expect(left).not.toBe(await headOf(omh));
    expect(notices(omh).at(-1)).toEqual(checkPassed({ command: CHECK, tree: left }));
    expect(callsTo(omh, "ask")).toEqual([]);
    expect(await push(omh)).toEqual(allowed);

    expect(callsTo(omh, "exec")).toHaveLength(1);
    expect(await rules(omh)).toEqual(["uncommitted", "uncommitted"]);
  });

  test("is refused over the quest's own file before any run, and runs the check when pushed again", async () => {
    await using omh = await unchecked(() => PASSES);
    await write(omh.repo.path, "b.ts");

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(" leaves out b.ts."),
    });
    expect(omh.driver.calls).toEqual([]);
    expect(await push(omh)).toEqual(allowed);

    expect(steps(omh.driver)).toEqual(["exec", "ask"]);
  });

  test("is refused when the host drops the call during the run, which records nothing", async () => {
    const running = Promise.withResolvers<void>();
    await using omh = await unchecked(() => {
      running.resolve();
      return new Promise<never>(() => {});
    });
    const call = new AbortController();

    const outcome = omh.driver.emitToolBefore(shell(omh, "git push"), call.signal);
    await running.promise;
    call.abort();

    expect(await outcome).toMatchObject({ kind: "refused" });
    expect(await rules(omh)).toEqual(["no-receipt"]);
    expect((await omh.ctx.runner.read("s1"))?.receipts).toEqual([]);
    expect(notices(omh)).toEqual([runningCheck(CHECK, await headOf(omh))]);

    omh.driver.script.exec = () => PASSES;
    expect(await push(omh)).toEqual(allowed);
  });

  test("is judged on the commit that HEAD names after the run", async () => {
    await using omh = await questing();
    omh.driver.script.exec = async (_, { cwd }) => {
      await commit(omh, "b.ts");
      await write(cwd, "c.ts");
      return PASSES;
    };

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(" leaves out c.ts."),
    });
    expect(await rowsOf(omh, "ship")).toMatchObject([{ tree: await headOf(omh) }]);
  });

  test("runs the check once, and is refused as unchecked when a commit lands right after that run", async () => {
    await using omh = await unchecked(() => PASSES);
    const { trace } = omh.ctx;
    const append = trace.append.bind(trace);
    trace.append = async (row) => {
      const written = await append(row);
      if (row.kind === "receipt" && callsTo(omh, "exec").length === 1) await commit(omh, "b.ts");
      return written;
    };

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("has no passing check. Run `bun run check` on it"),
    });
    expect(callsTo(omh, "exec")).toHaveLength(1);
    expect(await rowsOf(omh, "ship")).toMatchObject([
      { rule: "no-receipt", tree: await headOf(omh) },
    ]);
  });

  test("waits for the run also when the user types meanwhile", async () => {
    const [running, gate] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    await using omh = await unchecked(async () => {
      running.resolve();
      await gate.promise;
      return PASSES;
    });

    const pushed = push(omh);
    await running.promise;
    await omh.driver.emitUserPrompt(userPrompt("Any news?"));
    gate.resolve();

    expect(await pushed).toEqual(allowed);
    expect(callsTo(omh, "exec").map(({ args }) => args[1].signal?.aborted)).toEqual([false]);
    expect(await rowsOf(omh, "transition")).toEqual([]);
    expect(await verdicts(omh)).toEqual(["ok"]);
  });

  test("shares the run with a PR command sent beside it", async () => {
    await using omh = await questing();
    const waiting = bothWaiting(omh);
    omh.driver.script.exec = () => waiting.then(() => PASSES);

    const both = [shell(omh, "git push"), shell(omh, "gh pr create --fill")];
    const outcomes = await Promise.all(both.map((call) => omh.driver.emitToolBefore(call)));

    expect(outcomes).toEqual([allowed, allowed]);
    expect(callsTo(omh, "exec")).toHaveLength(1);
    const tree = await headOf(omh);
    const opening = runningCheck(CHECK, tree);
    expect(notices(omh)).toEqual([opening, opening, checkPassed({ command: CHECK, tree })]);
  });
});

describe("a push beside files that were uncommitted before the quest", () => {
  const yes = answers({ kind: "option", id: "push" });
  const no = answers({ kind: "option", id: "cancel" });
  const question = (files: string) =>
    `The check passed with changes that this commit leaves out and that were there before this quest: ${files}. Push anyway?`;

  /** The Conductor writes `files`, runs the check and commits only `added`. */
  async function work(omh: Started, files: string[], added = files): Promise<void> {
    for (const file of files) await writeFile(join(omh.repo.path, file), "export {};\n");
    await ran(omh, shell(omh, CHECK));
    await omh.repo.git("add", ...added);
    await omh.repo.git("commit", "-qm", "work");
  }

  // `a.ts` is tracked, and `notes.md` is not.
  test.each(["notes.md", "a.ts"])("asks the user, and names %s", async (file) => {
    await using omh = await questing(yes, { [file]: "mine\n" });
    await work(omh, ["b.ts"]);

    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    expect(callsTo(omh, "ask").map((call) => call.args[1])).toMatchObject([
      { text: question(file) },
    ]);
    const reason = question(file);
    expect(await rowsOf(omh, "ship")).toMatchObject([
      { tree: await headOf(omh), verdict: "confirmed", rule: "uncommitted", reason },
    ]);
    expect((await omh.ctx.runner.read("s1"))?.shippedTree).toBe(await headOf(omh));
  });

  test("is refused on the user's no", async () => {
    await using omh = await questing(no, { "notes.md": "mine\n" });
    await work(omh, ["b.ts"]);

    expect(await ran(omh, shell(omh, "git push"))).toMatchInlineSnapshot(`
      {
        "kind": "refused",
        "reason": 
      "OMH asked the user: The check passed with changes that this commit leaves out and that were there before this quest: notes.md. Push anyway?

      They chose not to push. Settle it with them before you push again."
      ,
      }
    `);
    expect(await rowsOf(omh, "ship")).toMatchObject([{ verdict: "declined", rule: "uncommitted" }]);
  });

  test("is refused, with no question, while a file the quest made is left out too", async () => {
    await using omh = await questing(yes, { "notes.md": "mine\n" });
    await work(omh, ["b.ts", "c.ts"], ["b.ts"]);

    expect(await ran(omh, shell(omh, "git push"))).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(" leaves out c.ts."),
    });
    expect(callsTo(omh, "ask")).toEqual([]);

    await omh.repo.git("add", "c.ts");
    await omh.repo.git("commit", "-qm", "the rest");
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    expect(callsTo(omh, "ask").map((call) => call.args[1])).toMatchObject([
      { text: question("notes.md") },
    ]);
    expect(await verdicts(omh)).toEqual(["refused", "confirmed"]);
  });

  test("is asked about the second time, when the user edits their file during the quest", async () => {
    await using omh = await questing(yes, { "notes.md": "mine\n" });
    await writeFile(join(omh.repo.path, "notes.md"), "mine, with more\n");
    await work(omh, ["b.ts"]);

    expect(await ran(omh, shell(omh, "git push"))).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("leaves out notes.md."),
    });
    expect(callsTo(omh, "ask")).toEqual([]);
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    const text =
      "The check passed with changes that this commit leaves out: notes.md. Push anyway?";
    expect(callsTo(omh, "ask").map((call) => call.args[1])).toMatchObject([{ text }]);
    expect(await rules(omh)).toEqual(["uncommitted", "uncommitted"]);

    await work(omh, ["c.ts"]);
    expect(await ran(omh, shell(omh, "git push"))).toMatchObject({ kind: "refused" });
  });

  test("is refused over a forgotten file, though it was refused before for its failing check", async () => {
    await using omh = await questing({ script: { ...yes.script, exec: () => ({ exitCode: 1 }) } });
    await ran(omh, shell(omh, "git push"));
    await writeFile(join(omh.repo.path, "c.ts"), "export {};\n");
    await ran(omh, shell(omh, CHECK));

    expect(await ran(omh, shell(omh, "git push"))).toMatchObject({ kind: "refused" });
    expect(await rules(omh)).toEqual(["red", "uncommitted"]);
    expect(callsTo(omh, "ask")).toEqual([]);
  });

  test("is asked about the second time, when each failing run rewrites a report git does not ignore", async () => {
    await using omh = await questing(yes, { "notes.md": "mine\n" });
    await work(omh, ["b.ts"]);
    const check = async (report: string) => {
      const call = shell(omh, CHECK);
      await omh.driver.emitToolBefore(call);
      await writeFile(join(omh.repo.path, "junit.xml"), report);
      await omh.driver.emitToolAfter(call, { exitCode: 1, output: "2 fail\n", ms: 1 });
    };

    await check("run 1\n");
    expect(await ran(omh, shell(omh, "git push"))).toMatchObject({ kind: "refused" });
    await check("run 2\n");
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    expect(await rules(omh)).toEqual(["uncommitted", "red"]);
  });

  test("is refused over the next quest's files too, on a commit this one was refused for", async () => {
    await using omh = await questing(yes);
    await work(omh, ["b.ts", "c.ts"], ["b.ts"]);
    await ran(omh, shell(omh, "git push"));

    await omh.driver.emitUserPrompt(userPrompt("Plan the next change", { agent: AGENT.plan }));
    await writeFile(join(omh.repo.path, "d.ts"), "export {};\n");
    await ran(omh, shell(omh, CHECK));
    expect(await ran(omh, shell(omh, "git push"))).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("leaves out d.ts."),
    });
    expect((await rowsOf(omh, "ship")).map((row) => row.quest)).toEqual([1, 2]);
    expect(callsTo(omh, "ask")).toEqual([]);
  });

  test("asks with no paths when git has lost the tree the quest started on", async () => {
    await using omh = await questing(yes, { "notes.md": "mine\n" });
    await work(omh, ["b.ts"]);
    const start = (await omh.ctx.runner.read("s1"))?.startTree ?? "";
    await rm(join(omh.repo.path, ".git", "objects", start.slice(0, 2), start.slice(2)));

    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    expect(callsTo(omh, "ask").map((call) => call.args[1])).toMatchObject([
      { text: expect.stringMatching(/^The check passed on your working tree, but it differs/) },
    ]);
  });

  test("asks nothing once the commit's own tree has passed", async () => {
    await using omh = await questing(no);
    await work(omh, ["b.ts"]);
    await writeFile(join(omh.repo.path, "notes.md"), "mine\n");
    await ran(omh, shell(omh, CHECK));

    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    expect(callsTo(omh, "ask")).toEqual([]);
  });
});

describe("a push in a project whose check nothing names", () => {
  const push = (omh: Started) => ran(omh, shell(omh, "git push"));
  const typed = (text: string): Answer => ({ kind: "text", text });
  const picked = (id: string): Answer => ({ kind: "option", id });
  const blocking = { path: "b.ts", line: 4, severity: "blocking", why: "Loses a row." } as const;
  const finds = (...defects: (typeof blocking)[]) => ({
    createHelper: () => ({ submits: [{ defects }] }),
  });

  /** A quest with one commit to push, and no check but the one that the user's answers name. */
  async function unnamed(
    replies: Answer[],
    { script = {}, critic = false }: { script?: FakeScripts; critic?: boolean } = {}
  ): Promise<Started> {
    const omh = await questing({
      options: { flags: { critic } },
      script: {
        exec: () => ({ exitCode: 0 }),
        ask: () => replies.shift() ?? { kind: "dismissed" },
        ...script,
      },
    });
    await commit(omh, "b.ts");
    return omh;
  }

  /** The commands that OMH ran. */
  const commands = (omh: Started) =>
    omh.driver.calls.flatMap((call) => (call.method === "exec" ? [call.args[0]] : []));
  /** What the user saw and was asked, and what ran, in order. */
  const felt = (omh: Started) =>
    omh.driver.calls.map((call) => {
      if (call.method === "postNotice") {
        return call.args[1].label.replace(/\b[0-9a-f]{7}\b/, "<tree>");
      }
      return call.method === "ask" ? `ask: ${call.args[1].title}` : call.method;
    });
  const ASKS = "ask: a push needs this project's check";
  const nextQuest = async (omh: Started, file: string) => {
    await omh.driver.emitUserPrompt(userPrompt("Now the next change", { agent: AGENT.plan }));
    await commit(omh, file);
  };

  test("asks once, runs the command the user names, and goes by it from then on", async () => {
    await using omh = await unnamed([typed("npm test")]);

    expect(await push(omh)).toEqual(allowed);
    expect(felt(omh)).toEqual([
      ASKS,
      "OMH ▸ this repo's check is now npm test",
      "OMH ▸ running npm test on <tree> before the push",
      "exec",
      "OMH ✓ npm test passed on <tree>",
    ]);
    await nextQuest(omh, "c.ts");
    expect(await push(omh)).toEqual(allowed);
    await commit(omh, "d.ts");
    await ran(omh, shell(omh, "npm test"));
    expect(await push(omh)).toEqual(allowed);

    expect(callsTo(omh, "ask")).toHaveLength(1);
    expect(callsTo(omh, "exec")).toHaveLength(2);
    expect((await omh.rows()).filter((row) => row.kind === "receipt")).toMatchObject([
      { by: "omh", command: "npm test", exit: 0 },
      { by: "omh", command: "npm test", exit: 0 },
      { by: "agent", command: "npm test", exit: 0 },
    ]);
    expect((await rowsOf(omh, "ship")).map(({ verdict, rule }) => [verdict, rule])).toEqual([
      ["ok", undefined],
      ["ok", undefined],
      ["ok", undefined],
    ]);
  });

  test("is asked about in no later session of the repo, nor in one of another worktree", async () => {
    await using omh = await unnamed([typed("npm test")]);
    expect(await push(omh)).toEqual(allowed);
    await using other = await linkedWorktree(omh.repo);
    for (const [id, repo] of [
      ["s2", omh.repo],
      ["s3", other],
    ] as const) {
      const { host, driver } = createFakeHost({ exec: () => ({ exitCode: 0 }) });
      const input = { directory: repo.path, options: { flags: { critic: false } } };
      const stop = await start(host, input, [shipGuard, receipts]);
      const session = { id };
      await driver.emitUserPrompt(userPrompt("Push the branch", { session }));
      await commit({ repo }, `${id}.ts`);
      const call = shell({ repo }, "git push", { session });
      expect(await driver.emitToolBefore(call)).toEqual(allowed);
      expect(steps(driver)).toEqual(["exec"]);
      await stop();
    }
  });

  test("goes to its review, and later ones ask nothing but say that nothing reviewed them, once the user says that it has none", async () => {
    await using omh = await unnamed([picked("none")], { critic: true, script: finds() });

    expect(await push(omh)).toEqual(allowed);
    expect(felt(omh)).toEqual([
      ASKS,
      `OMH ▸ no check in this repo from now on: your answer is in ${keptFile(omh.ctx.dir)}`,
      "OMH ▸ Professor Snape (Critic) is reading <tree> before the push",
      "createHelper",
      "OMH ✓ Professor Snape (Critic) read <tree> and found nothing that blocks it",
    ]);
    const before = felt(omh).length;
    await commit(omh, "c.ts");
    expect(await push(omh)).toEqual(allowed);

    expect(felt(omh).slice(before)).toEqual(["OMH ! nothing reviewed <tree>"]);
    expect(await rowsOf(omh, "ship")).toMatchObject([
      { verdict: "ok", rule: "no-check" },
      { verdict: "ok", rule: "no-check" },
    ]);
    expect(report(await omh.rows()).commits).toEqual({
      sent: 2,
      checked: 0,
      allowed: 2,
      unexplained: 0,
    });
  });

  test("let go once after the quest's review, says that nothing reviewed it either", async () => {
    await using omh = await unnamed([picked("push"), picked("push")], {
      critic: true,
      script: finds(),
    });
    expect(await push(omh)).toEqual(allowed);
    const before = felt(omh).length;
    await commit(omh, "c.ts");

    expect(await push(omh)).toEqual(allowed);

    expect(felt(omh).slice(before)).toEqual([ASKS, "OMH ! nothing reviewed <tree>"]);
  });

  test("goes out once on the user's word, and the next one asks again", async () => {
    await using omh = await unnamed([picked("push"), picked("push")]);

    expect(await push(omh)).toEqual(allowed);
    expect(await ran(omh, shell(omh, "gh pr create --fill"))).toEqual(allowed);
    expect(callsTo(omh, "ask")).toHaveLength(1);
    await commit(omh, "c.ts");
    expect(await push(omh)).toEqual(allowed);

    expect(callsTo(omh, "ask")).toHaveLength(2);
    expect(callsTo(omh, "exec")).toEqual([]);
    expect(await rowsOf(omh, "ship")).toMatchObject([
      { verdict: "confirmed", rule: "no-check" },
      { verdict: "ok" },
      { verdict: "confirmed", rule: "no-check" },
    ]);
  });

  test.each(["none", "push"])(
    "is still refused over a blocking defect when the user picks %p",
    async (id) => {
      await using omh = await unnamed([picked(id)], { critic: true, script: finds(blocking) });

      expect(await push(omh)).toMatchObject({
        kind: "refused",
        reason: expect.stringContaining("b.ts:4 Loses a row."),
      });
      expect(felt(omh).at(-1)).toBe("createHelper");
      expect(callsTo(omh, "ask")).toHaveLength(1);
      expect(await rules(omh)).toEqual(["review"]);
    }
  );

  test("has one question for a push and the PR beside it", async () => {
    const answer = Promise.withResolvers<Answer>();
    const opened = Promise.withResolvers<void>();
    await using omh = await unnamed([], {
      script: {
        ask: () => {
          opened.resolve();
          return answer.promise;
        },
      },
    });
    const both = ["git push", "gh pr create --fill"].map((line) => ran(omh, shell(omh, line)));
    await opened.promise;
    answer.resolve(typed("npm test"));

    expect(await Promise.all(both)).toEqual([allowed, allowed]);
    expect(callsTo(omh, "ask")).toHaveLength(1);
  });

  test("is refused with what the user typed when OMH can't take it twice", async () => {
    await using omh = await unnamed([typed("npm test || true"), typed("npm test; true")]);

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining('They answered: "npm test; true".'),
    });
    expect(await rowsOf(omh, "ship")).toMatchObject([{ verdict: "declined", rule: "no-check" }]);
    expect(commands(omh)).toEqual([]);
  });

  test("is the user's to judge when the host doesn't let OMH run the command they named, which is kept", async () => {
    await using omh = await unnamed([typed("npm test"), picked("cancel")], {
      script: { exec: () => ({ refused: true }) },
    });

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(/not allowed to run `npm test`.*Push unverified\?/),
    });
    expect(felt(omh)).toEqual([
      ASKS,
      "OMH ▸ this repo's check is now npm test",
      "OMH ▸ running npm test on <tree> before the push",
      "exec",
      "OMH ! not allowed to run npm test before the push",
      "ask: a push needs your answer",
    ]);
    expect(await readKept(omh.ctx.dir)).toBe("npm test");
  });

  test("names the file that keeps the command when it fails, as a wrong one does", async () => {
    await using omh = await unnamed([typed("fix it first")], {
      script: { exec: () => ({ exitCode: 127, output: "sh: fix: command not found\n" }) },
    });

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(`\`${keptFile(omh.ctx.dir)}\``),
    });
    expect(await readKept(omh.ctx.dir)).toBe("fix it first");
    expect(await rules(omh)).toEqual(["red"]);

    await rm(keptFile(omh.ctx.dir));
    await push(omh);
    expect(callsTo(omh, "ask")).toHaveLength(2);
  });

  test.each([
    ["the user names another", 1, (omh: Started) => rm(keptFile(omh.ctx.dir))],
    ["they edit their answer", 0, (omh: Started) => keepCheck(omh.ctx.dir, "npm test", 0)],
    [
      "an AGENTS.md that git ignores names another",
      0,
      async ({ repo }: Started) => {
        await writeFile(join(repo.path, ".git/info/exclude"), "AGENTS.md\n");
        await writeFile(join(repo.path, "AGENTS.md"), "## Checks\n\n`npm test`\n");
      },
    ],
  ])("goes by no run of an earlier check once %s", async (_, questions, change) => {
    await using omh = await unnamed([typed("npm test")]);
    await keepCheck(omh.ctx.dir, "make", 0);
    await ran(omh, shell(omh, "make"));
    await change(omh);

    expect(await push(omh)).toEqual(allowed);

    expect(callsTo(omh, "ask")).toHaveLength(questions);
    expect(commands(omh)).toEqual(["npm test"]);
  });

  test("goes by no run of an earlier check, a pass or a red, once the user says that there is none", async () => {
    for (const exitCode of [0, 1]) {
      await using omh = await unnamed([]);
      await keepCheck(omh.ctx.dir, "make", 0);
      await ran(omh, shell(omh, "make"), { exitCode });
      await keepCheck(omh.ctx.dir, null, 0);

      expect(await push(omh)).toEqual(allowed);
      expect(await rowsOf(omh, "ship")).toMatchObject([{ verdict: "ok", rule: "no-check" }]);
    }
  });

  test("from another repo is asked about, though this one has no check", async () => {
    await using omh = await unnamed([picked("cancel")]);
    await using outside = await gitRepo();
    await outside.git("commit", "-q", "--allow-empty", "-m", "outside");
    await keepCheck(omh.ctx.dir, null, 0);

    expect(await ran(omh, shell(omh, "git push", { cwd: outside.path }))).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("OMH checks only"),
    });
    expect(await rules(omh)).toEqual(["elsewhere"]);
    expect(await push(omh)).toEqual(allowed);
  });

  test("from another worktree is refused and then asked about, though this project has no check and its commit was red here", async () => {
    await using omh = await unnamed([picked("cancel")]);
    await keepCheck(omh.ctx.dir, "make", 0);
    await ran(omh, shell(omh, "make"), { exitCode: 1 });
    await keepCheck(omh.ctx.dir, null, 0);
    await using other = await linkedWorktree(omh.repo, "--detach");

    for (const questions of [0, 1]) {
      const refused = await ran(omh, shell({ repo: other }, "git push origin HEAD"));
      expect(refused).toMatchObject({ kind: "refused" });
      expect(callsTo(omh, "ask")).toHaveLength(questions);
    }
    expect(await rules(omh)).toEqual(["elsewhere", "elsewhere"]);
  });

  test("that is refused anyway is refused first, with no question", async () => {
    await using omh = await unnamed([picked("push")]);
    await omh.repo.git("switch", "-qc", "other");
    await commit(omh, "other.ts");
    await omh.repo.git("switch", "-q", "-");

    for (const line of ["git commit -am x && git push", "git push origin other"]) {
      expect(await ran(omh, shell(omh, line))).toMatchObject({ kind: "refused" });
    }
    expect(await rules(omh)).toEqual(["commit-first", "other-commit"]);
    expect(callsTo(omh, "ask")).toEqual([]);
  });
});
