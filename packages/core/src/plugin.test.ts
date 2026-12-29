import { describe, expect, test } from "bun:test";
import { chmod, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CAST } from "@omh/assets";
import { AGENT } from "./host/types";
import { MODULES, start, wire } from "./plugin";
import type { Cleanup, ModuleContext, OmhModule } from "./runtime/module";
import {
  conductorIdle,
  createFakeHost,
  type GitRepo,
  gitRepo,
  linkedWorktree,
  openBits,
  ran,
  type Started,
  shExec,
  shell,
  startOnFake,
  tempDir,
  treeOf,
  userPrompt,
} from "./testing";

const fakeHost = () => createFakeHost().host;

/** The options of a test that pushes and isn't about the review. */
const CHECK_ALONE = { check: "bun run check", flags: { critic: false } };

function recorder() {
  const log: string[] = [];
  const mod = (name: string, cleanup?: Cleanup): OmhModule => ({
    name,
    register: (ctx) => {
      log.push(`register ${name}`);
      ctx.defer(
        cleanup ??
          (() => {
            log.push(`cleanup ${name}`);
          })
      );
    },
  });
  return { log, mod };
}

test("each start registers every module once, and stop releases them in reverse order", async () => {
  await using repo = await gitRepo();
  const { log, mod } = recorder();
  const modules = [mod("a"), mod("b")];

  await (await start(fakeHost(), { directory: repo.path }, modules))();
  await (await start(fakeHost(), { directory: repo.path }, modules))();

  expect(log).toEqual([
    "register a",
    "register b",
    "cleanup b",
    "cleanup a",
    "register a",
    "register b",
    "cleanup b",
    "cleanup a",
  ]);
});

test("an async register finishes before the next module registers", async () => {
  await using repo = await gitRepo();
  const { log, mod } = recorder();
  const slow: OmhModule = {
    name: "slow",
    register: async (ctx) => {
      await Promise.resolve();
      log.push("register slow");
      ctx.defer(() => {
        log.push("cleanup slow");
      });
    },
  };

  await (await start(fakeHost(), { directory: repo.path }, [slow, mod("b")]))();

  expect(log).toEqual(["register slow", "register b", "cleanup b", "cleanup slow"]);
});

test("a second stop() does nothing", async () => {
  await using repo = await gitRepo();
  const { log, mod } = recorder();
  const stop = await start(fakeHost(), { directory: repo.path }, [mod("a")]);

  await stop();
  await stop();

  expect(log).toEqual(["register a", "cleanup a"]);
});

test("stop() aborts the signal before any cleanup runs", async () => {
  await using repo = await gitRepo();
  const seen: boolean[] = [];
  const stop = await start(fakeHost(), { directory: repo.path }, [
    {
      name: "watcher",
      register: ({ signal, defer }) => {
        seen.push(signal.aborted);
        defer(() => {
          seen.push(signal.aborted);
        });
      },
    },
  ]);

  await stop();

  expect(seen).toEqual([false, true]);
});

test("stop() also aborts the signal each onToolBefore handler got", async () => {
  await using repo = await gitRepo();
  const { host, driver } = createFakeHost();
  const signals: AbortSignal[] = [];
  const aborted = () => signals.map((signal) => signal.aborted);
  const stop = await start(host, { directory: repo.path }, [
    {
      name: "hook",
      register: ({ host }) =>
        host.onToolBefore(async (_, signal) => {
          signals.push(signal);
        }),
    },
  ]);
  await driver.emitToolBefore({
    id: "m1/c1",
    step: "m1",
    session: { id: "s1" },
    tool: "web",
    agent: AGENT.conductor,
    kind: "other",
  });
  expect(aborted()).toEqual([false]);

  await stop();

  expect(aborted()).toEqual([true]);
});

test("a module that fails halfway releases what it deferred, and the modules before it", async () => {
  await using repo = await gitRepo();
  const { log, mod } = recorder();
  const broken: OmhModule = {
    name: "broken",
    register: (ctx) => {
      ctx.defer(() => {
        log.push("cleanup broken's first hook");
      });
      throw new Error("boom");
    },
  };

  const started = start(fakeHost(), { directory: repo.path }, [mod("a"), broken, mod("c")]);

  await expect(started).rejects.toThrow('OMH module "broken" failed to register');
  expect(log).toEqual(["register a", "cleanup broken's first hook", "cleanup a"]);
});

test("a failed start whose release also fails reports the register failure first", async () => {
  await using repo = await gitRepo();
  const broken: OmhModule = {
    name: "broken",
    register: ({ defer }) => {
      defer(() => {
        throw new Error("cleanup failed");
      });
      throw new Error("boom");
    },
  };

  const error = await start(fakeHost(), { directory: repo.path }, [broken]).catch(
    (failure: unknown) => failure
  );

  expect(error).toBeInstanceOf(AggregateError);
  expect((error as AggregateError).errors.map((failure: Error) => failure.message)).toEqual([
    'OMH module "broken" failed to register',
    "OMH cleanup failed",
  ]);
});

test("a failing cleanup does not skip the others, and stop() reports every failure", async () => {
  await using repo = await gitRepo();
  const { log, mod } = recorder();
  const stop = await start(fakeHost(), { directory: repo.path }, [
    mod("a"),
    mod("b", () => {
      throw new Error("b failed");
    }),
  ]);

  const error = await stop().catch((failure: unknown) => failure);

  expect(error).toBeInstanceOf(AggregateError);
  expect((error as AggregateError).errors).toEqual([new Error("b failed")]);
  expect(log).toEqual(["register a", "register b", "cleanup a"]);
});

test("a stop() from inside an abort listener does nothing", async () => {
  await using repo = await gitRepo();
  const { log, mod } = recorder();
  let stop = async () => {};
  stop = await start(fakeHost(), { directory: repo.path }, [
    mod("a"),
    {
      name: "eager",
      register: ({ signal }) => {
        signal.addEventListener("abort", () => void stop());
      },
    },
  ]);

  await stop();

  expect(log).toEqual(["register a", "cleanup a"]);
});

test("a second stop() after a failed cleanup resolves", async () => {
  await using repo = await gitRepo();
  const stop = await start(fakeHost(), { directory: repo.path }, [
    {
      name: "broken",
      register: ({ defer }) => {
        defer(() => {
          throw new Error("cleanup failed");
        });
      },
    },
  ]);

  await expect(stop()).rejects.toBeInstanceOf(AggregateError);
  await expect(stop()).resolves.toBeUndefined();
});

test("deferring after stop() is refused, so nothing is left unreleased", async () => {
  await using repo = await gitRepo();
  let ctx: ModuleContext | undefined;
  const stop = await start(fakeHost(), { directory: repo.path }, [
    {
      name: "late",
      register: (context) => {
        ctx = context;
      },
    },
  ]);

  await stop();

  expect(() => ctx?.defer(() => undefined)).toThrow("OMH has stopped");
});

test("start, stop, then start again leaves exactly one live registration of each kind", async () => {
  await using repo = await gitRepo();
  const everything: OmhModule = {
    name: "everything",
    register: async ({ host }) => {
      await host.onUserPrompt(async () => {});
      await host.onToolBefore(async () => {});
      await host.onToolAfter(async () => {});
      await host.onIdle(async () => {});
      await host.onRunEnd(async () => {});
      await host.onUsage(async () => {});
      await host.registerAgent({ id: AGENT.conductor, mode: "primary" });
      await host.transformAgent(AGENT.explore, (agent) => agent);
      await host.registerCommand({
        name: "probe",
        description: "Probe",
        agent: AGENT.conductor,
        text: (typed) => typed,
      });
    },
  };
  const { host, driver } = createFakeHost();

  await (await start(host, { directory: repo.path }, [everything]))();
  expect(new Set(Object.values(driver.live()))).toEqual(new Set([0]));

  await start(host, { directory: repo.path }, [everything]);

  // The runner's own hooks, beside the module's.
  expect(driver.live()).toEqual({
    onUserPrompt: 2,
    onToolBefore: 1,
    onToolAfter: 2,
    onIdle: 2,
    onRunEnd: 2,
    onUsage: 1,
    registerAgent: 1,
    transformAgent: 1,
    registerCommand: 1,
  });
});

test("a start closes OMH's directory if others can enter it, and makes none", async () => {
  await using repo = await gitRepo();
  const git = join(repo.path, ".git");
  const before = await readdir(git);

  await (await start(fakeHost(), { directory: repo.path }))();
  expect(await readdir(git)).toEqual(before);

  await mkdir(join(git, "omh"));
  await chmod(join(git, "omh"), 0o755);
  await (await start(fakeHost(), { directory: repo.path }))();
  expect(await openBits(join(git, "omh"))).toBe(0);
});

test("OMH's own modules register the Conductor, the Scouts, the Critic and the slash commands, and no tool", async () => {
  await using repo = await gitRepo();
  const { host, driver } = createFakeHost();

  const stop = await start(host, { directory: repo.path });
  const calls = driver.calls.map((call) => call.method);
  const conductor = driver.agent(AGENT.conductor);
  const scout = driver.agent(AGENT.explore, { id: AGENT.explore, mode: "subagent" });
  const critic = driver.agent(AGENT.critic);
  await stop();

  const names = [CAST.conductor.name, CAST.scout.name, CAST.critic.name];
  expect([conductor?.name, scout?.name, critic?.name]).toEqual(names);
  // Agents and commands are all a start registers. A tool would take another call, as a helper's
  // `submit` does, which lives in the helper's own session.
  const registrations = ["registerAgent", "transformAgent", "registerCommand"];
  expect(calls.filter((method) => !registrations.includes(method))).toEqual([]);
});

test("with no options, OMH's own modules review a quest's change of one line before its first push", async () => {
  await using omh = await startOnFake({
    modules: MODULES,
    parts: wire,
    script: { exec: () => ({ exitCode: 0 }), createHelper: () => ({ submits: [{ defects: [] }] }) },
  });
  const { driver, repo } = omh;
  const commit = async (file: string, text: string) => {
    await writeFile(join(repo.path, file), text);
    await repo.git("add", "-A");
    await repo.git("commit", "-qm", file);
  };
  await commit("AGENTS.md", "## Checks\n\n```sh\nbun run check\n```\n");
  await repo.git("update-ref", "refs/remotes/origin/main", "HEAD");

  await driver.emitUserPrompt(userPrompt("Fix it, and push"));
  await commit("a.ts", "export {};\n");
  expect(await ran(omh, shell(omh, "git push"))).toEqual({ kind: "allowed" });
  await driver.emitIdle(conductorIdle());

  expect((await omh.ctx.runner.read("s1"))?.node).toBe("done");
  const kinds = (await omh.rows()).map((row) => row.kind);
  expect(kinds.filter((kind) => ["review", "ship", "fault"].includes(kind))).toEqual([
    "review",
    "ship",
  ]);
});

test("`/ship for issue 42` in a new session has the Critic read the change against an ask that ends in what was typed", async () => {
  await using omh = await startOnFake({
    modules: MODULES,
    parts: wire,
    options: { check: "bun run check" },
    script: { exec: () => ({ exitCode: 0 }), createHelper: () => ({ submits: [{ defects: [] }] }) },
  });
  const { driver, repo } = omh;
  const commit = async (text: string) => {
    await writeFile(join(repo.path, "a.ts"), `// ${text}\n`);
    await repo.git("add", "-A");
    await repo.git("commit", "-qm", text);
  };
  await commit("first");
  await repo.git("update-ref", "refs/remotes/origin/main", "HEAD");
  // By an earlier session, or the user.
  await commit("the work");

  await driver.emitCommand("ship", "for issue 42", userPrompt(""));
  expect(await ran(omh, shell(omh, "git push"))).toEqual({ kind: "allowed" });

  const briefs = driver.calls.flatMap((call) =>
    call.method === "createHelper" ? [call.args[0].prompt] : []
  );
  expect(briefs).toHaveLength(1);
  const [, ask = ""] = /<ask>\n([\s\S]*?)\n<\/ask>/.exec(briefs[0] ?? "") ?? [];
  expect(ask).toStartWith("Ship the work that is done here");
  expect(ask).toEndWith("for issue 42");
});

test("the user reads the Critic's character beside its role, where the Conductor and the trace have the role", async () => {
  const defect = { path: "a.ts", line: 1, why: "Loses a row." };
  const minor = { ...defect, severity: "minor" };
  const found = [[{ ...defect, severity: "blocking" }, minor], [minor]];
  await using omh = await startOnFake({
    modules: MODULES,
    parts: wire,
    options: { check: "bun run check" },
    script: {
      exec: () => ({ exitCode: 0 }),
      createHelper: () => ({ submits: [{ defects: found.shift() }] }),
      ask: () => ({ kind: "text", text: "Not yet" }),
    },
  });
  const { driver, repo } = omh;
  const commit = async (text: string) => {
    await writeFile(join(repo.path, "a.ts"), `// ${text}\n`);
    await repo.git("add", "-A");
    await repo.git("commit", "-qm", text);
  };
  const push = () => ran(omh, shell(omh, "git push"));
  await commit("first");
  await repo.git("update-ref", "refs/remotes/origin/main", "HEAD");

  // A refusal over a defect, the user's no to the same commit, and the fix with a minor defect.
  await driver.emitUserPrompt(userPrompt("Fix it, and push"));
  await commit("change");
  const refused = [await push(), await push()];
  await commit("fix");
  expect(await push()).toEqual({ kind: "allowed" });

  const naming = driver.shown.filter((text) => text.includes("Critic"));
  expect(naming.map((text) => text.replace(/\b[0-9a-f]{7}\b/g, "<tree>"))).toMatchInlineSnapshot(`
    [
      "OMH ▸ running bun run check while Professor Snape (Critic) reads <tree> before the push",
      "OMH ✗ Professor Snape (Critic) read <tree> and found 1 blocking defect and 1 minor defect",
      
    "Professor Snape (Critic) found 1 blocking defect in this commit:
    - a.ts:1 Loses a row.

    Headmaster Dumbledore (Conductor) gave no reason with this push.

    Push anyway?"
    ,
      "OMH ▸ running bun run check while Professor Snape (Critic) reads <tree> before the push",
      "OMH ✓ Professor Snape (Critic) read <tree> and found nothing that blocks it, and 1 minor defect",
    ]
  `);
  expect(refused).toEqual([
    { kind: "refused", reason: expect.stringMatching(/^OMH: the Critic read /) },
    { kind: "refused", reason: expect.stringMatching(/^OMH asked the user: The Critic found /) },
  ]);
  expect(JSON.stringify(await omh.rows())).not.toContain(CAST.critic.character);
});

test.each([
  "bun run check 2>&1 | tail -40",
  "sed -i s/8/21/ a.ts\nbun run check 2>&1 | grep -E 'ERROR|BUILD' | head -20",
])(
  "OMH's own pieces take a quest from prompt to ready on the Conductor's own %j, with one quiet notice and no run",
  async (command) => {
    await using omh = await startOnFake({
      modules: MODULES,
      parts: wire,
      options: { check: "bun run check" },
    });
    const { driver, repo } = omh;
    const call = { session: { id: "s1" }, agent: AGENT.conductor };
    const paths = [join(repo.path, "a.ts")];
    const check = {
      ...call,
      id: "m2/c1",
      step: "m2",
      tool: "shell",
      kind: "shell",
      command,
      cwd: repo.path,
    } as const;

    await driver.emitUserPrompt(userPrompt("Fix the failing test"));
    await writeFile(join(repo.path, "a.ts"), "export const a = 1;\n");
    const edit = { ...call, id: "m1/c1", step: "m1", tool: "edit" };
    const edited = { exitCode: null, output: "", ms: null };
    await driver.emitToolAfter({ ...edit, kind: "edit", paths }, edited);
    await driver.emitToolBefore(check);
    await driver.emitToolAfter(check, { exitCode: 0, output: "120 pass\n", ms: 1_000 });
    const session = { id: "s1" };
    await driver.emitUsage({ session, input: 9_000, cacheRead: 5_000, output: 100, usd: 0.25 });
    await driver.emitIdle(conductorIdle());
    await driver.emitIdle(conductorIdle());

    expect(await omh.ctx.runner.read("s1")).toMatchObject({ node: "ready" });
    const rows = (await omh.rows()).map((row) =>
      row.kind === "transition" ? `${row.from} -${row.on}-> ${row.to}` : row.kind
    );
    expect(rows).toEqual([
      "start",
      "receipt",
      "request",
      "build -idle-> verify",
      "verify -joined-> ready",
    ]);
    expect((await omh.rows()).at(-1)).toMatchObject({ steps: 1, tokens: 9_100, usd: 0.25 });
    expect(driver.calls.map((made) => made.method)).not.toContain("exec");
    const notices = driver.calls.flatMap((made) =>
      made.method === "postNotice" ? [made.args[1]] : []
    );
    expect(notices).toMatchObject([
      { label: expect.stringMatching(/^OMH ✓ bun run check passed on /), quiet: true },
    ]);
  }
);

test("with no options, a quest whose fix rounds are spent asks the user, and writes no fault", async () => {
  let run = 0;
  const names = ["one", "two", "three", "four"];
  await using omh = await startOnFake({
    modules: MODULES,
    parts: wire,
    script: {
      exec: () => ({ exitCode: 1, output: `fail: ${names[run++]}\n` }),
      ask: () => ({ kind: "dismissed" }),
    },
  });
  const { driver, repo } = omh;
  const agents = "# Project\n\n## Checks\n\n```sh\nbun run check\n```\n";
  await writeFile(join(repo.path, "AGENTS.md"), agents);

  await driver.emitUserPrompt(userPrompt("Fix the failing test"));
  for (const name of names) {
    await writeFile(join(repo.path, "a.ts"), `// ${name}\n`);
    await driver.emitIdle(conductorIdle());
  }

  expect(await omh.ctx.runner.read("s1")).toMatchObject({ node: "ask", question: "escalation" });
  const rows = await omh.rows();
  expect(rows.filter((row) => row.kind === "fault")).toEqual([]);
  expect(rows.at(-1)).toMatchObject({ from: "verify", on: "joined", to: "ask" });
  const said = driver.calls.flatMap((call) =>
    call.method === "postNotice" || call.method === "ask" ? [call.args[1]] : []
  );
  // `verifying` and `red` at each of three stops, then `verifying` and the question.
  expect(said).toHaveLength(8);
});

test("a push the user asks for at ready ships the quest that went green", async () => {
  await using omh = await startOnFake({
    modules: MODULES,
    parts: wire,
    options: CHECK_ALONE,
  });
  const { driver, repo } = omh;
  const questNow = async () => {
    const state = await omh.ctx.runner.read("s1");
    return [state?.quest, state?.node, state?.outcome];
  };

  await driver.emitUserPrompt(userPrompt("Fix the failing test"));
  await writeFile(join(repo.path, "a.ts"), "export const a = 1;\n");
  await repo.git("switch", "-qc", "fix");
  await repo.git("add", "-A");
  await repo.git("commit", "-qm", "fix");
  await ran(omh, shell(omh, "bun run check"));
  await driver.emitIdle(conductorIdle());
  await driver.emitIdle(conductorIdle());
  expect(await questNow()).toEqual([1, "ready", undefined]);
  await driver.emitUserPrompt(userPrompt("Push it"));
  await ran(omh, shell(omh, "git push -u origin fix"));

  expect(await questNow()).toEqual([1, "done", "shipped"]);
  const rows = (await omh.rows()).map((row) =>
    row.kind === "transition" ? `${row.from} -${row.on}-> ${row.to}` : row.kind
  );
  expect(rows).toEqual([
    "start",
    "receipt",
    "build -idle-> verify",
    "verify -joined-> ready",
    "prompt",
    "ship",
    "ready -shipped-> done",
    "done",
  ]);
});

test("after the user's no to a push whose check OMH ran, the stop ends the run and asks for no push", async () => {
  await using omh = await startOnFake({
    modules: MODULES,
    parts: wire,
    options: CHECK_ALONE,
    script: { ask: () => ({ kind: "option", id: "cancel" }), exec: () => ({ exitCode: 0 }) },
  });
  const { driver, repo } = omh;
  await repo.git("commit", "--allow-empty", "-qm", "first");
  await writeFile(join(repo.path, "notes.md"), "mine\n");
  await driver.emitUserPrompt(userPrompt("Fix the test and push it"));
  await writeFile(join(repo.path, "a.ts"), "export const a = 1;\n");
  await repo.git("add", "a.ts");
  await repo.git("commit", "-qm", "fix");

  expect(await ran(omh, shell(omh, "git push"))).toMatchObject({ kind: "refused" });
  const before = driver.calls.length;
  await driver.emitIdle(conductorIdle());

  expect(driver.calls.slice(before)).toMatchObject([
    { method: "postNotice", args: [{ id: "s1" }, { quiet: true }] },
  ]);
  expect(await omh.ctx.runner.read("s1")).toMatchObject({ node: "ready" });
});

describe("a push beside the user's uncommitted notes, which they said yes to", () => {
  /** Edits, runs the check, commits the edit alone and pushes it, all before the first stop. */
  async function pushed(check: { exitCode: number; output: string }) {
    const omh = await startOnFake({
      modules: MODULES,
      parts: wire,
      options: CHECK_ALONE,
      script: { ask: () => ({ kind: "option", id: "push" }) },
    });
    const write = (file: string) => writeFile(join(omh.repo.path, file), `${file}\n`);
    await omh.repo.git("commit", "--allow-empty", "-qm", "first");
    await write("notes.md");
    await omh.driver.emitUserPrompt(userPrompt("Fix the test and push it"));
    await write("a.ts");
    await ran(omh, shell(omh, "bun run check"), check);
    await omh.repo.git("add", "a.ts");
    await omh.repo.git("commit", "-qm", "fix");
    await ran(omh, shell(omh, "git push"));
    return { ...omh, write };
  }
  const methods = (omh: Started) => omh.driver.calls.map((call) => call.method);

  test.each([
    { exitCode: 0, output: "2 pass\n" },
    { exitCode: 1, output: "1 fail\n" },
  ])(
    "ends the quest as shipped at the next stop, with no notice: exit $exitCode",
    async (check) => {
      await using omh = await pushed(check);
      await omh.driver.emitIdle(conductorIdle());

      expect(await omh.ctx.runner.read("s1")).toMatchObject({ node: "done", outcome: "shipped" });
      expect(methods(omh)).toContain("ask");
      expect(methods(omh)).not.toContain("postNotice");
    }
  );

  test("leaves what the Conductor changes after it to be verified", async () => {
    await using omh = await pushed({ exitCode: 1, output: "1 fail\n" });
    await omh.write("b.ts");
    await omh.driver.emitIdle(conductorIdle());

    expect((await omh.ctx.runner.read("s1"))?.outcome).toBeUndefined();
    expect(methods(omh)).toContain("postNotice");
  });
});

describe("a check written with a pipe into tail (#110)", () => {
  const sources = ["the check option", "AGENTS.md"] as const;

  /** OMH with its own pieces, the user's no to any push, and `check` given by `source`. */
  async function questing(source: (typeof sources)[number], check: string): Promise<Started> {
    const omh = await startOnFake({
      modules: MODULES,
      parts: wire,
      options: { ...CHECK_ALONE, check: source === "AGENTS.md" ? undefined : check },
      script: { exec: shExec, ask: () => ({ kind: "option", id: "cancel" }) },
    });
    const agents = `## Checks\n\n\`\`\`sh\n${check}\n\`\`\`\n`;
    if (source === "AGENTS.md") await writeFile(join(omh.repo.path, "AGENTS.md"), agents);
    await omh.driver.emitUserPrompt(userPrompt("Fix the test and push it"));
    await writeFile(join(omh.repo.path, "a.ts"), "export const a = 1;\n");
    return omh;
  }
  const commit = async ({ repo }: Started) => {
    await repo.git("add", "-A");
    await repo.git("commit", "-qm", "fix");
  };
  const node = async (omh: Started) => (await omh.ctx.runner.read("s1"))?.node;
  const execs = ({ driver }: Started) =>
    driver.calls.flatMap((call) => (call.method === "exec" ? [call.args[0]] : []));
  const shipped = async (omh: Started) =>
    (await omh.rows()).flatMap((row) => (row.kind === "ship" ? [[row.verdict, row.rule]] : []));

  test.each(sources)(
    "given by %s, failing in OMH's run, refuses the push and is red at the stop",
    async (source) => {
      await using omh = await questing(source, "false 2>&1 | tail -5");
      await commit(omh);

      expect(await ran(omh, shell(omh, "git push"))).toMatchObject({
        kind: "refused",
        reason: expect.stringMatching(/^OMH ran `false` on your working tree before the push/),
      });
      await omh.driver.emitIdle(conductorIdle());

      expect(execs(omh)).toEqual(["false"]);
      expect(await shipped(omh)).toEqual([["refused", "red"]]);
      expect(await node(omh)).toBe("build");
    }
  );

  test.each(sources)(
    "given by %s, failing in the Conductor's run of that line, is red at the stop, and the push is refused on the user's no",
    async (source) => {
      await using omh = await questing(source, "false 2>&1 | tail -5");

      const check = shell(omh, "false 2>&1 | tail -5");
      expect(await ran(omh, check, { exitCode: 1 })).toMatchObject({ pipefail: true });
      await omh.driver.emitIdle(conductorIdle());
      expect(await node(omh)).toBe("build");
      await commit(omh);

      expect(await ran(omh, shell(omh, "git push"))).toMatchObject({ kind: "refused" });
      expect(execs(omh)).toEqual([]);
      expect(await shipped(omh)).toEqual([["declined", "red"]]);
    }
  );

  test.each(sources)(
    "given by %s, passing in the Conductor's run of that line, counts, and OMH runs nothing",
    async (source) => {
      await using omh = await questing(source, "true 2>&1 | tail -5");

      await ran(omh, shell(omh, "true 2>&1 | tail -5"));
      await omh.driver.emitIdle(conductorIdle());
      await commit(omh);

      expect(await node(omh)).toBe("ready");
      expect(await ran(omh, shell(omh, "git push"))).toMatchObject({ kind: "allowed" });
      expect(execs(omh)).toEqual([]);
      expect(await shipped(omh)).toEqual([["ok", undefined]]);
    }
  );
});

test("a Checks block of several commands lets no push out on its first one, and has the user pick the check (#115, #127)", async () => {
  await using omh = await startOnFake({
    modules: MODULES,
    parts: wire,
    options: { ...CHECK_ALONE, check: undefined },
    script: { exec: shExec, ask: () => ({ kind: "option", id: "cancel" }) },
  });
  const { repo, driver } = omh;
  await writeFile(join(repo.path, "AGENTS.md"), "## Checks\n\n```sh\ncd .\nfalse\n```\n");
  await driver.emitUserPrompt(userPrompt("Fix the test and push it"));
  await writeFile(join(repo.path, "a.ts"), "export const a = 1;\n");
  await driver.emitIdle(conductorIdle());
  await repo.git("add", "-A");
  await repo.git("commit", "-qm", "fix");

  expect(await ran(omh, shell(omh, "git push"))).toMatchObject({ kind: "refused" });
  const labels = driver.calls.flatMap((call) =>
    call.method === "postNotice" ? [call.args[1].label.replace(/[0-9a-f]{7}/, "<tree>")] : []
  );
  expect(labels).toEqual(["OMH ▸ no check yet: OMH asks at the next push"]);
  const asked = driver.calls.flatMap((call) => (call.method === "ask" ? [call.args[1]] : []));
  expect(asked.map(({ options }) => options.map(({ id }) => id))).toEqual([
    ["push", "cd .", "false", "none", "cancel"],
  ]);
  expect(driver.calls.some((call) => call.method === "exec")).toBe(false);
  const rows = await omh.rows();
  expect(rows.filter((row) => row.kind === "receipt")).toEqual([]);
  expect(rows.filter((row) => row.kind === "ship")).toMatchObject([
    { verdict: "declined", rule: "no-check" },
  ]);
});

describe("a session that moves into another worktree of its repo (#128)", () => {
  /** As OpenCode does: each folder gets a plugin instance of its own, and the session is in one. */
  const startIn = (repo?: GitRepo): Promise<Started> =>
    startOnFake({
      ...(repo && { repo }),
      modules: MODULES,
      parts: wire,
      options: { check: "bun run check" },
      script: {
        exec: () => ({ exitCode: 0 }),
        createHelper: () => ({ submits: [{ defects: [] }] }),
      },
    });
  const commit = async ({ repo }: Started, file: string) => {
    await writeFile(join(repo.path, file), "export {};\n");
    await repo.git("add", "-A");
    await repo.git("commit", "-qm", file);
  };
  const calls = ({ driver }: Started, method: string) =>
    driver.calls.filter((call) => call.method === method);
  const quest = ({ ctx }: Started) => ctx.runner.read("s1");

  test("goes on with its quest there: the stop, the Conductor's own check, the review and the push", async () => {
    await using root = await startIn();
    await commit(root, "first.ts");
    await root.repo.git("update-ref", "refs/remotes/origin/main", "HEAD");
    await writeFile(join(root.repo.path, "notes.md"), "mine, and left behind\n");
    await root.driver.emitUserPrompt(userPrompt("Fix it in a new worktree, and push"));
    await using there = await startIn(await linkedWorktree(root.repo));

    await writeFile(join(there.repo.path, "a.ts"), "export const a = 1;\n");
    await there.driver.emitIdle(conductorIdle());
    const { path: cwd } = there.repo;
    expect(calls(there, "exec")).toMatchObject([{ args: ["bun run check", { cwd }] }]);
    expect(await quest(there)).toMatchObject({ quest: 1, node: "ready" });

    await commit(there, "b.ts");
    await ran(there, shell(there, "bun run check"));
    expect(await ran(there, shell(there, "git push"))).toEqual({ kind: "allowed" });
    await there.driver.emitIdle(conductorIdle());

    expect(calls(there, "exec")).toHaveLength(1);
    expect(calls(there, "createHelper")).toHaveLength(1);
    expect(await quest(there)).toMatchObject({ quest: 1, node: "done", outcome: "shipped" });
    const [ship, ...more] = (await there.rows()).filter((row) => row.kind === "ship");
    expect(ship).toMatchObject({ verdict: "ok" });
    expect(ship).not.toHaveProperty("rule");
    expect(more).toEqual([]);
    expect(root.driver.calls.filter(({ method }) => !/(Agent|Command)$/.test(method))).toEqual([]);
  });

  test("after a push refused from its first folder gets that commit its check and its review", async () => {
    await using root = await startIn();
    await commit(root, "first.ts");
    await root.repo.git("update-ref", "refs/remotes/origin/main", "HEAD");
    await root.driver.emitUserPrompt(userPrompt("Fix it in a new worktree, and push"));
    await using there = await startIn(await linkedWorktree(root.repo));
    await commit(there, "a.ts");

    const line = `cd ${there.repo.path} && git push`;
    expect(await ran(root, shell(root, line))).toMatchObject({ kind: "refused" });
    expect(await ran(there, shell(there, "git push"))).toEqual({ kind: "allowed" });

    const rows = await there.rows();
    const ships = rows.filter((row) => row.kind === "ship");
    expect(ships).toMatchObject([{ verdict: "refused", rule: "elsewhere" }, { verdict: "ok" }]);
    const tree = ships.at(-1)?.tree;
    expect(rows.filter((row) => row.kind === "receipt")).toMatchObject([{ tree, exit: 0 }]);
    expect(rows.filter((row) => row.kind === "review")).toMatchObject([{ tree, verdict: "ship" }]);
    expect(calls(root, "ask")).toEqual([]);
  });

  test("and back is served by its first instance again, with what the quest has since", async () => {
    await using root = await startIn();
    await commit(root, "first.ts");
    await root.driver.emitUserPrompt(userPrompt("Fix it"));
    await using there = await startIn(await linkedWorktree(root.repo));
    await writeFile(join(there.repo.path, "a.ts"), "export const a = 1;\n");
    await ran(there, shell(there, "bun run check"));

    await writeFile(join(root.repo.path, "a.ts"), "export const a = 1;\n");
    await root.driver.emitIdle(conductorIdle());

    // The same files, so the run in the worktree speaks for them here too.
    expect(await quest(root)).toMatchObject({ quest: 1, node: "ready" });
    expect(calls(root, "exec")).toEqual([]);
  });

  test("and back after the quest's end leaves the user's own work there alone, at a stop and at their prompt", async () => {
    await using root = await startIn();
    await commit(root, "first.ts");
    await root.repo.git("update-ref", "refs/remotes/origin/main", "HEAD");
    await root.driver.emitUserPrompt(userPrompt("Fix it in a new worktree, push, and come back"));
    await using there = await startIn(await linkedWorktree(root.repo));
    await commit(there, "a.ts");
    await there.driver.emitIdle(conductorIdle());
    expect(await ran(there, shell(there, "git push"))).toEqual({ kind: "allowed" });
    await writeFile(join(root.repo.path, "notes.md"), "mine, and unfinished\n");

    await root.driver.emitIdle(conductorIdle());
    expect(await quest(root)).toMatchObject({ quest: 1, node: "done", outcome: "shipped" });
    expect(calls(root, "exec")).toEqual([]);

    await root.driver.emitUserPrompt(userPrompt("What did you change?"));
    const startTree = await treeOf(root.repo.path);
    expect(await quest(root)).toMatchObject({ quest: 2, startTree });
  });
});

test("start registers the runner's hooks once, then each module, which gets root, trace, now and runner", async () => {
  await using repo = await gitRepo();
  const { host, driver } = createFakeHost();
  const seen: unknown[] = [];
  const mod = (name: string): OmhModule => ({
    name,
    register: (ctx) => {
      seen.push({ name, live: { ...driver.live() } });
      seen.push({ root: ctx.root, now: ctx.now(), runner: Object.keys(ctx.runner).sort() });
    },
  });
  await mkdir(join(repo.path, "src"));

  const stop = await start(host, { directory: join(repo.path, "src"), now: () => 42 }, [
    mod("a"),
    mod("b"),
  ]);
  await stop();

  const runnerHooks = { onUserPrompt: 1, onToolAfter: 1, onIdle: 1, onRunEnd: 1 };
  const shape = {
    root: await realpath(repo.path),
    now: 42,
    runner: ["dispatch", "read", "startNext", "update"],
  };
  expect(seen).toMatchObject([
    { name: "a", live: runnerHooks },
    shape,
    { name: "b", live: runnerHooks },
    shape,
  ]);
});

test("each module's trace writes to OMH's directory", async () => {
  await using repo = await gitRepo();
  let ctx: ModuleContext | undefined;
  const stop = await start(fakeHost(), { directory: repo.path }, [
    {
      name: "writer",
      register: (context) => {
        ctx = context;
      },
    },
  ]);
  const row = { kind: "prompt", ts: 1, session: "s1", quest: 1, node: "build" } as const;

  await ctx?.trace.append(row);
  await stop();

  const text = await readFile(join(repo.path, ".git", "omh", "events.jsonl"), "utf8");
  expect(JSON.parse(text)).toEqual({ v: 1, ...row });
});

test("a second stop() while the first still runs waits for it, and never rejects", async () => {
  await using repo = await gitRepo();
  const release = Promise.withResolvers<void>();
  const log: string[] = [];
  const stop = await start(fakeHost(), { directory: repo.path }, [
    {
      name: "slow",
      register: ({ defer }) => {
        defer(async () => {
          await release.promise;
          log.push("released");
          throw new Error("cleanup failed");
        });
      },
    },
  ]);

  const first = stop().catch(() => log.push("first rejected"));
  const second = stop().then(() => log.push("second resolved"));
  release.resolve();
  await Promise.all([first, second]);

  expect(log).toEqual(["released", "first rejected", "second resolved"]);
});

test("a registration the host refuses fails the start, which releases what was held", async () => {
  await using repo = await gitRepo();
  const { host, driver } = createFakeHost();
  const twice: OmhModule = {
    name: "twice",
    register: async ({ host }) => {
      await host.onIdle(async () => {});
      await host.registerAgent({ id: AGENT.critic, mode: "internal" });
      await host.registerAgent({ id: AGENT.critic, mode: "internal" });
    },
  };

  await expect(start(host, { directory: repo.path }, [twice])).rejects.toThrow(
    'OMH module "twice" failed to register'
  );
  expect(driver.live()).toMatchObject({ onIdle: 0, registerAgent: 0 });
});

test("each module reads the options, parsed with every default filled in", async () => {
  await using repo = await gitRepo();
  let config: ModuleContext["config"] | undefined;
  const stop = await start(
    fakeHost(),
    { options: { fix: { maxRounds: 1 } }, directory: repo.path },
    [
      {
        name: "reader",
        register: (ctx) => {
          config = ctx.config;
        },
      },
    ]
  );
  await stop();

  expect(config?.fix).toEqual({ maxRounds: 1 });
  expect(config?.review).toEqual({ maxPerQuest: 2 });
});

test("invalid options reject before any module registers, naming the key", async () => {
  await using repo = await gitRepo();
  const { log, mod } = recorder();

  const started = start(fakeHost(), { options: { checkTimeoutMs: 0 }, directory: repo.path }, [
    mod("a"),
  ]);

  await expect(started).rejects.toThrow(
    "OMH options are invalid: checkTimeoutMs: expected a whole number of milliseconds"
  );
  expect(log).toEqual([]);
});

test("outside a git repo nothing registers, and stop resolves", async () => {
  await using dir = await tempDir();
  const { host, driver } = createFakeHost();
  const { log, mod } = recorder();

  const stop = await start(host, { directory: dir.path }, [mod("a")]);
  await stop();

  expect(log).toEqual([]);
  expect(new Set(Object.values(driver.live()))).toEqual(new Set([0]));
});

test("invalid options reject outside a git repo too", async () => {
  await using dir = await tempDir();

  const started = start(fakeHost(), { options: { checkTimeoutMs: 0 }, directory: dir.path });

  await expect(started).rejects.toThrow("OMH options are invalid: checkTimeoutMs");
});
