import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scopeHost } from "../host/scope";
import { AGENT } from "../host/types";
import { start, wire } from "../plugin";
import {
  callsTo,
  conductorIdle,
  configOf,
  createFakeHost,
  type FakeScripts,
  gitRepo,
  joinFacts,
  rowsOf,
  type Started,
  startOnFake,
  stopFacts,
  stubParts,
  tempDir,
  userPrompt,
} from "../testing";
import { createTrace } from "../trace/file";
import { totalsOf } from "../trace/rows";
import type { Facts, FeatureContext, ModuleContext, Runner, RunnerParts } from "./module";
import { createRunner } from "./runner";

const s1 = { id: "s1" };
const idle = { on: "idle", idle: conductorIdle() } as const;
const quest = (omh: Started) => omh.ctx.runner.read("s1");
const moves = async (omh: Started) =>
  (await omh.rows()).flatMap((row) =>
    row.kind === "transition" ? [`${row.from} -${row.on}-> ${row.to}`] : []
  );
const notices = (omh: Started) =>
  omh.driver.calls.flatMap((call) => (call.method === "postNotice" ? [call.args[1].label] : []));

/** Started OMH with a quest at `build` in session `s1`. */
async function questing(options: Parameters<typeof startOnFake>[0] = {}): Promise<Started> {
  const omh = await startOnFake(options);
  await omh.driver.emitUserPrompt(userPrompt("Fix the failing test"));
  return omh;
}

/** Stub pieces with `verify` replaced: it gets the context its feature would, and the effect's. */
function withVerify(
  verify: (ctx: FeatureContext, signal: AbortSignal) => Promise<ReturnType<typeof joinFacts>>
): (ctx: FeatureContext) => RunnerParts {
  return (ctx) => ({
    ...stubParts(),
    effects: { ...stubParts().effects, verify: async ({ signal }) => verify(ctx, signal) },
  });
}

/** A verify that runs the check through the host, under the effect's signal. */
const checking = withVerify(async (ctx, signal) => {
  const run = await ctx.host.exec("bun test", {
    cwd: ctx.root,
    timeoutMs: 1_000,
    signal,
    session: s1,
  });
  return joinFacts({ check: run.kind === "ran" && run.exitCode === 0 ? "pass" : "fail" });
});

test("read sees every update queued before it, and a session with no quest reads and saves nothing", async () => {
  await using omh = await startOnFake();
  const { runner } = omh.ctx;

  await runner.update("s1", (s) => ({ ...s, reopened: 1 }));
  expect(await runner.read("s1")).toBeUndefined();
  expect(existsSync(join(omh.repo.path, ".git", "omh", "runs"))).toBe(false);

  await omh.driver.emitUserPrompt(userPrompt("Fix the failing test"));
  void runner.update("s1", (s) => ({ ...s, reopened: 1 }));
  expect(await runner.read("s1")).toMatchObject({ reopened: 1 });
});

test("an update that breaks the schema rejects, keeps the saved state, and the next update saves", async () => {
  await using omh = await questing();
  const { runner } = omh.ctx;
  const before = await runner.read("s1");

  const overflowing = runner.update("s1", (s) => ({ ...s, shells: -1 }));

  await expect(overflowing).rejects.toThrow();
  expect(await runner.read("s1")).toEqual(before);
  await runner.update("s1", (s) => ({ ...s, reopened: 1 }));
  expect(await runner.read("s1")).toMatchObject({ reopened: 1 });
});

test.each([
  ["an update then a dispatch", true],
  ["a dispatch then an update", false],
])("%s fired together apply in order, and neither loses the other's change", async (_, first) => {
  await using omh = await questing();
  const { runner } = omh.ctx;
  const update = () => runner.update("s1", (s) => ({ ...s, reopened: 1 }));
  const shipped = () => runner.dispatch("s1", { on: "shipped", tree: "t7" });

  await Promise.all(first ? [update(), shipped()] : [shipped(), update()]);

  expect(await runner.read("s1")).toMatchObject({ reopened: 1, shippedTree: "t7" });
});

test.each(["plan", "verify", "ask", "done"] as const)(
  "a stop at %s reads no facts and moves nothing",
  async (node) => {
    let facts = 0;
    const parts: RunnerParts = {
      ...stubParts(),
      facts: async () => {
        facts += 1;
        return { kind: "ok", stop: stopFacts() };
      },
    };
    await using omh = await questing({ parts: () => parts });
    await omh.ctx.runner.update("s1", (s) => ({ ...s, node }));

    await omh.driver.emitIdle(conductorIdle());

    expect(facts).toBe(0);
    expect(await quest(omh)).toMatchObject({ node });
    expect(await moves(omh)).toEqual([]);
  }
);

test("facts that throw or find no tree write a fault row and leave the quest at build, and the next stop verifies", async () => {
  const results: (() => Promise<Facts>)[] = [
    async () => {
      throw new Error("git exploded");
    },
    async () => ({ kind: "no-tree", reason: "fatal: not a tree" }),
    async () => ({ kind: "ok", stop: stopFacts() }),
  ];
  const parts: RunnerParts = {
    ...stubParts(),
    facts: async () => {
      const next = results.shift();
      if (next === undefined) throw new Error("the test reads facts at three stops only");
      return next();
    },
  };
  await using omh = await questing({ parts: () => parts, now: () => 7 });

  await omh.driver.emitIdle(conductorIdle());
  await omh.driver.emitIdle(conductorIdle());
  expect(await quest(omh)).toMatchObject({ node: "build" });
  await omh.driver.emitIdle(conductorIdle());

  const rows = await omh.rows();
  expect(rows.filter((row) => row.kind === "fault")).toEqual([
    {
      v: 1,
      kind: "fault",
      ts: 7,
      session: "s1",
      quest: 1,
      node: "build",
      during: "facts",
      reason: "git exploded",
    },
    {
      v: 1,
      kind: "fault",
      ts: 7,
      session: "s1",
      quest: 1,
      node: "build",
      during: "facts",
      reason: "fatal: not a tree",
    },
  ]);
  expect(await moves(omh)).toEqual(["build -idle-> verify", "verify -joined-> ready"]);
});

test("dispatch resolves with the edge step took, and with none when nothing moved", async () => {
  await using omh = await questing();
  const { runner } = omh.ctx;

  // No edge leaves `build` on a push: the next stop decides.
  const nothing = await runner.dispatch("s1", { on: "shipped", tree: "t9" });
  await omh.driver.emitIdle(conductorIdle());
  const shipped = await runner.dispatch("s1", { on: "shipped", tree: "t1" });

  expect(nothing.edge).toBeUndefined();
  expect(shipped.edge).toMatchObject({ from: "ready", on: "shipped", to: "done" });
  expect(await quest(omh)).toMatchObject({ node: "done", outcome: "shipped" });
});

test("a feature raises only shipped, so no join, stop or answer skips the runner", () => {
  const raise = (runner: Runner) => {
    // @ts-expect-error The runner dispatches a join itself, and drops one whose stop was interrupted.
    void runner.dispatch("s1", { on: "joined", join: joinFacts() });
    // @ts-expect-error Only the runner's idle hook stops, and the runner reads the stop's facts.
    void runner.dispatch("s1", idle);
    // @ts-expect-error The runner answers, from the question it asked or the user's next prompt.
    void runner.dispatch("s1", { on: "answered", answer: "stop" });
    void runner.dispatch("s1", { on: "shipped", tree: "t1" });
  };
  expect(raise).toBeFunction();
});

test("a duplicate idle after build -> verify reads no facts and verifies once", async () => {
  const gate = Promise.withResolvers<void>();
  let [facts, verified] = [0, 0];
  const parts: RunnerParts = {
    ...stubParts(),
    facts: async () => {
      facts += 1;
      return { kind: "ok", stop: stopFacts() };
    },
    effects: {
      ...stubParts().effects,
      verify: async () => {
        verified += 1;
        await gate.promise;
        return joinFacts();
      },
    },
  };
  await using omh = await questing({ parts: () => parts });

  const first = omh.driver.emitIdle(conductorIdle());
  await omh.driver.emitIdle(conductorIdle());
  gate.resolve();
  await first;

  expect([facts, verified]).toEqual([1, 1]);
  expect(await moves(omh)).toEqual(["build -idle-> verify", "verify -joined-> ready"]);
});

test("a long verify does not hold up updates from other hooks", async () => {
  const [started, gate] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const parts = withVerify(async () => {
    started.resolve();
    await gate.promise;
    return joinFacts();
  });
  await using omh = await questing({ parts });

  const stop = omh.driver.emitIdle(conductorIdle());
  await started.promise;
  await omh.driver.emitToolAfter(
    {
      id: "c1",
      step: "m1",
      session: s1,
      tool: "bash",
      agent: AGENT.conductor,
      kind: "shell",
      command: "ls",
      cwd: "/",
    },
    { exitCode: 0, output: "", ms: 3 }
  );
  await omh.ctx.runner.update("s1", (s) => ({ ...s, reopened: 1 }));

  expect(await quest(omh)).toMatchObject({
    node: "verify",
    reopened: 1,
    stats: { toolCalls: 1 },
  });
  gate.resolve();
  await stop;
  expect(await quest(omh)).toMatchObject({ node: "ready", reopened: 1 });
});

test("a stop resolves only after the verifying notice, the join and the join's notice, in that order", async () => {
  await using omh = await questing({ parts: checking, script: { exec: () => ({ exitCode: 0 }) } });

  await omh.driver.emitIdle(conductorIdle());

  const log = omh.driver.calls.map((call) =>
    call.method === "postNotice" ? call.args[1].label : call.method
  );
  expect(log.slice(-3)).toEqual(["OMH verifying", "exec", "OMH green"]);
});

test("an interrupt during a stop aborts the check, posts nothing more, and leaves the quest at build", async () => {
  const running = Promise.withResolvers<void>();
  await using omh = await questing({
    parts: checking,
    script: {
      exec: () => {
        running.resolve();
        return new Promise<never>(() => {});
      },
    },
  });
  const interrupt = new AbortController();

  const stop = omh.driver.emitIdle(conductorIdle(), interrupt.signal);
  await running.promise;
  interrupt.abort();
  await stop;

  const runs = omh.driver.calls.flatMap((call) => (call.method === "exec" ? [call.args[1]] : []));
  expect(runs.map((run) => run.signal?.aborted)).toEqual([true]);
  expect(notices(omh)).toEqual(["OMH verifying"]);
  expect(await quest(omh)).toMatchObject({ node: "build" });
  expect(await moves(omh)).toEqual(["build -idle-> verify", "verify -interrupted-> build"]);
});

test("a stop sent right after an interrupt, while the first still settles, comes after interrupted and verifies", async () => {
  const running = Promise.withResolvers<void>();
  let runs = 0;
  await using omh = await questing({
    parts: checking,
    script: {
      exec: () => {
        runs += 1;
        if (runs > 1) return { exitCode: 0 };
        running.resolve();
        return new Promise<never>(() => {});
      },
    },
  });
  const interrupt = new AbortController();

  const first = omh.driver.emitIdle(conductorIdle(), interrupt.signal);
  await running.promise;
  interrupt.abort();
  const second = omh.driver.emitIdle(conductorIdle());
  await Promise.all([first, second]);

  expect(await moves(omh)).toEqual([
    "build -idle-> verify",
    "verify -interrupted-> build",
    "build -idle-> verify",
    "verify -joined-> ready",
  ]);
  expect(notices(omh)).toEqual(["OMH verifying", "OMH verifying", "OMH green"]);
});

test("a prompt during a stop's check ends the run, is kept, and the next stop verifies", async () => {
  const running = Promise.withResolvers<void>();
  let runs = 0;
  await using omh = await questing({
    parts: checking,
    script: {
      exec: () => {
        runs += 1;
        if (runs > 1) return { exitCode: 0 };
        running.resolve();
        return new Promise<never>(() => {});
      },
    },
  });

  const stop = omh.driver.emitIdle(conductorIdle());
  await running.promise;
  await omh.driver.emitUserPrompt(userPrompt("Rename it too"));
  await stop;

  const [run] = callsTo(omh, "exec");
  expect(run?.args[1].signal?.aborted).toBe(true);
  expect(notices(omh)).toEqual(["OMH verifying"]);
  expect(await quest(omh)).toMatchObject({ node: "build", followUps: ["Rename it too"] });

  await omh.driver.emitIdle(conductorIdle());
  expect(notices(omh)).toEqual(["OMH verifying", "OMH verifying", "OMH green"]);
  expect(await moves(omh)).toEqual([
    "build -idle-> verify",
    "verify -prompted-> build",
    "build -idle-> verify",
    "verify -joined-> ready",
  ]);
});

/** A stop whose verify waits for `finish`. */
async function verifying() {
  const [started, finish] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const signals: AbortSignal[] = [];
  const omh = await questing({
    parts: withVerify(async (_, signal) => {
      signals.push(signal);
      started.resolve();
      await finish.promise;
      return joinFacts();
    }),
  });
  const stop = omh.driver.emitIdle(conductorIdle());
  await started.promise;
  return { omh, stop, signals, finish: finish.resolve };
}

test("a check that ends as a prompt arrives moves the quest once, whichever comes first", async () => {
  const late = await verifying();
  await using omh = late.omh;
  const said = omh.driver.emitUserPrompt(userPrompt("Rename it too"));
  late.finish();
  await Promise.all([said, late.stop]);
  expect(await moves(omh)).toEqual(["build -idle-> verify", "verify -prompted-> build"]);
  expect(notices(omh)).toEqual(["OMH verifying"]);

  const early = await verifying();
  await using other = early.omh;
  early.finish();
  await new Promise((queued) => setImmediate(queued));
  await Promise.all([other.driver.emitUserPrompt(userPrompt("Rename it too")), early.stop]);
  expect(await moves(other)).toEqual(["build -idle-> verify", "verify -joined-> ready"]);
  expect(await quest(other)).toMatchObject({ held: { ask: "Rename it too" }, followUps: [] });
});

test("a prompt to the plan agent during a stop's check ends the run, and starts its quest at plan", async () => {
  const { omh: started, stop, signals, finish } = await verifying();
  await using omh = started;

  await omh.driver.emitUserPrompt(userPrompt("Plan the next part", { agent: AGENT.plan }));
  expect(signals.map((signal) => signal.aborted)).toEqual([true]);
  finish();
  await stop;

  expect(await quest(omh)).toMatchObject({ quest: 2, node: "plan", ask: "Plan the next part" });
  expect(await moves(omh)).toEqual(["build -idle-> verify", "verify -prompted-> build"]);
  expect((await omh.rows()).slice(-2)).toMatchObject([
    { kind: "done", quest: 1, outcome: "replanned" },
    { kind: "start", quest: 2, node: "plan" },
  ]);
});

test("a prompt to the plan agent on a tree git can't hash still takes the quest from verify, so a stop verifies", async () => {
  const { omh: started, stop, finish } = await verifying();
  await using omh = started;
  await writeFile(join(omh.repo.path, ".git", "index"), "no index");

  await omh.driver.emitUserPrompt(userPrompt("Plan the next part", { agent: AGENT.plan }));
  finish();
  await stop;
  expect(await quest(omh)).toMatchObject({ quest: 1, node: "build" });

  await omh.driver.emitIdle(conductorIdle());
  expect(await quest(omh)).toMatchObject({ quest: 1, node: "ready" });
});

test("the next stop on the same tree runs the check itself, while the run that a prompt ended winds down", async () => {
  const [running, woundDown] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let [runs, verified] = [0, 0];
  const passes = { kind: "ran", exitCode: 0, output: "", ms: 1, timedOut: false } as const;
  const exec: FeatureContext["host"]["exec"] = async () => {
    runs += 1;
    if (runs > 1) return { ...passes, exitCode: 1 };
    running.resolve();
    // It takes no notice of its signal, and passes in the end.
    await woundDown.promise;
    return passes;
  };
  await using omh = await questing({
    options: { check: "bun test" },
    parts: (ctx) => {
      const real = wire({ ...ctx, host: { ...ctx.host, exec } });
      const verify: RunnerParts["effects"]["verify"] = (effect) => {
        const join = real.effects.verify(effect);
        verified += 1;
        if (verified === 2) woundDown.resolve();
        return join;
      };
      return { ...real, effects: { verify } };
    },
  });
  await writeFile(join(omh.repo.path, "a.ts"), "// changed\n");

  const first = omh.driver.emitIdle(conductorIdle());
  await running.promise;
  await omh.driver.emitUserPrompt(userPrompt("Any news?"));
  await Promise.all([first, omh.driver.emitIdle(conductorIdle())]);

  expect(runs).toBe(2);
  expect(await rowsOf(omh, "receipt")).toMatchObject([{ exit: 1, by: "omh", counted: true }]);
  expect(await moves(omh)).toEqual([
    "build -idle-> verify",
    "verify -prompted-> build",
    "build -idle-> verify",
    "verify -joined-> build",
  ]);
});

/** OMH with a quest that a red join takes straight to the escalation question. */
function asking(script: FakeScripts): Promise<Started> {
  const red = joinFacts({ check: "fail", failure: "f1" });
  const stub = stubParts();
  const parts: RunnerParts = { ...stub, effects: { ...stub.effects, verify: async () => red } };
  return questing({
    options: { fix: { maxRounds: 0 } },
    parts: () => parts,
    script,
  });
}

test("the ask effect asks the question step stored, stores nothing, and continue posts the choice and resumes build", async () => {
  const seen: unknown[] = [];
  let omh: Started | undefined;
  await using started = await asking({
    ask: async () => {
      seen.push(await omh?.ctx.runner.read("s1"));
      return { kind: "option", id: "continue" };
    },
  });
  omh = started;

  await started.driver.emitIdle(conductorIdle());

  expect(seen).toMatchObject([{ node: "ask", question: "escalation" }]);
  const asked = started.driver.calls.find((call) => call.method === "ask");
  expect(asked?.args[1]).toMatchObject({ text: "escalation?" });
  expect(await quest(started)).toMatchObject({ node: "build", attempts: { fix: 0 } });
  expect((await quest(started))?.question).toBeUndefined();
  expect(await moves(started)).toEqual([
    "build -idle-> verify",
    "verify -joined-> ask",
    "ask -answered-> build",
  ]);
  expect(notices(started)).toEqual(["OMH verifying", "OMH ▸ you chose: Continue"]);
});

test("stop at the escalation ends the quest as abandoned, and posts the choice once", async () => {
  await using omh = await asking({ ask: () => ({ kind: "option", id: "stop" }) });

  await omh.driver.emitIdle(conductorIdle());

  expect(await quest(omh)).toMatchObject({ node: "done", outcome: "abandoned" });
  expect((await omh.rows()).at(-1)).toMatchObject({ kind: "done", outcome: "abandoned" });
  const posted = omh.driver.calls.flatMap((call) =>
    call.method === "postNotice" ? [call.args[1]] : []
  );
  expect(posted.slice(1)).toMatchInlineSnapshot(`
    [
      {
        "label": "OMH ▸ you chose: Stop",
        "text": 
    "OMH asked the user:

    escalation?

    They chose: Stop"
    ,
      },
    ]
  `);
});

test("a text answer counts as continue, and its notice carries the text", async () => {
  await using omh = await asking({ ask: () => ({ kind: "text", text: "Try the other parser" }) });

  await omh.driver.emitIdle(conductorIdle());

  expect(await quest(omh)).toMatchObject({ node: "build" });
  const posted = omh.driver.calls.flatMap((call) =>
    call.method === "postNotice" ? [call.args[1]] : []
  );
  expect(posted.at(-1)?.text).toEndWith("They answered: Try the other parser");
});

test("a dismissed question dispatches nothing: the quest waits at ask for the next prompt", async () => {
  await using omh = await asking({ ask: () => ({ kind: "dismissed" }) });

  await omh.driver.emitIdle(conductorIdle());
  expect(await quest(omh)).toMatchObject({ node: "ask", question: "escalation" });
  expect(notices(omh)).toEqual(["OMH verifying"]);

  await omh.driver.emitUserPrompt(userPrompt("Go on"));
  expect(await quest(omh)).toMatchObject({ node: "build" });
});

test("after each move the saved node and the last transition row agree, with the quest's totals", async () => {
  const [started, gate] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const parts = withVerify(async () => {
    started.resolve();
    await gate.promise;
    return joinFacts();
  });
  await using omh = await questing({ parts });
  const { runner } = omh.ctx;
  const agree = async () => {
    const state = await runner.read("s1");
    const last = (await omh.rows()).findLast((row) => row.kind === "transition");
    expect(last).toMatchObject({ to: state?.node, ...(state && totalsOf(state)) });
  };
  const spend = (tokens: number) =>
    runner.update("s1", (s) => ({
      ...s,
      budget: { ...s.budget, tokens, usd: tokens / 1e6 },
      stats: {
        ...s.stats,
        steps: s.stats.steps + 1,
        toolCalls: s.stats.toolCalls + 2,
        toolMs: tokens / 10,
      },
    }));

  await spend(1_000);
  const stop = omh.driver.emitIdle(conductorIdle());
  await started.promise;
  await agree();
  await spend(2_000);
  gate.resolve();
  await stop;
  await agree();
  await spend(3_000);
  await runner.dispatch("s1", { on: "shipped", tree: "t1" });
  await agree();

  const done = (await omh.rows()).at(-1);
  expect(done).toMatchObject({
    kind: "done",
    outcome: "shipped",
    tokens: 3_000,
    steps: 3,
    tool_calls: 6,
  });
});

test("resume at verify takes interrupted, runs no effect, and the next stop verifies again", async () => {
  await using repo = await gitRepo();
  let effects = 0;
  const parts = (): RunnerParts => {
    const stub = stubParts();
    const counted = async () => {
      effects += 1;
      return joinFacts();
    };
    return { ...stub, effects: { ...stub.effects, verify: counted } };
  };
  let ctx: ModuleContext | undefined;
  const probe = {
    name: "probe",
    register: (context: ModuleContext) => {
      ctx = context;
    },
  };
  const old = createFakeHost();
  const stopOld = await start(old.host, { directory: repo.path }, [probe], parts);
  await old.driver.emitUserPrompt(userPrompt("Fix it"));
  await ctx?.runner.update("s1", (s) => ({ ...s, node: "verify" }));
  await stopOld();

  const next = createFakeHost();
  const stopNext = await start(next.host, { directory: repo.path }, [probe], parts);
  expect(await ctx?.runner.read("s1")).toMatchObject({ node: "build" });
  expect([effects, next.driver.calls.length]).toEqual([0, 0]);
  await next.driver.emitIdle(conductorIdle());
  expect(await ctx?.runner.read("s1")).toMatchObject({ node: "ready" });
  await stopNext();

  const read = await createTrace(join(repo.path, ".git", "omh")).read();
  const rows = read.kind === "ok" ? read.rows : [];
  expect(
    rows.flatMap((row) => (row.kind === "transition" ? [`${row.from} -${row.on}-> ${row.to}`] : []))
  ).toEqual(["verify -interrupted-> build", "build -idle-> verify", "verify -joined-> ready"]);
});

test.each([
  { node: "build", moved: ["build -idle-> verify", "verify -joined-> ready"] },
  { node: "ready", moved: ["ready -shipped-> done"] },
])("a quest that v0.2.0 left at $node goes on from its run file", async ({ node, moved }) => {
  await using omh = await startOnFake();
  const runs = join(omh.repo.path, ".git", "omh", "runs");
  await mkdir(runs, { recursive: true });
  await copyFile(join(import.meta.dir, "fixture", `v0.2.0-${node}.json`), join(runs, "s1.json"));

  if (node === "build") await omh.driver.emitIdle(conductorIdle());
  else await omh.ctx.runner.dispatch("s1", { on: "shipped", tree: "t1" });

  expect(await moves(omh)).toEqual([...moved]);
  expect(await readdir(runs)).toEqual(["s1.json"]);
});

test("with a trace that cannot be written, every move, effect and save happens as with a working one", async () => {
  await using repo = await gitRepo();
  await using dir = await tempDir();
  const blocked = join(dir.path, "not-a-dir");
  await writeFile(blocked, "a file where the trace's directory should be");
  const { host, driver } = createFakeHost();
  const controller = new AbortController();
  const runner = createRunner({
    ...stubParts(),
    host: scopeHost(host, () => {}, controller.signal),
    dir: dir.path,
    root: repo.path,
    trace: createTrace(blocked),
    config: configOf(),
    now: () => 1,
    signal: controller.signal,
  });

  await runner.prompt(userPrompt("Fix it"));
  await (await runner.dispatch("s1", idle)).settled;

  expect(await runner.read("s1")).toMatchObject({ node: "ready", readyTree: "t1" });
  expect(driver.calls.map((call) => call.method)).toEqual(["postNotice", "postNotice"]);
  expect(await createTrace(blocked).read()).toMatchObject({ kind: "failed" });
  controller.abort();
  await runner.drain();
});

/** Stub pieces where `during` throws `reason`, and every join is red. */
function throwing(during: "verify" | "notice" | "ask", reason: string): RunnerParts {
  const stub = stubParts();
  const boom = (): never => {
    throw new Error(reason);
  };
  const red = async () => joinFacts({ check: "fail", failure: "f1" });
  return {
    ...stub,
    effects: { ...stub.effects, verify: during === "verify" ? boom : red },
    notices: { ...stub.notices, verifying: during === "notice" ? boom : stub.notices.verifying },
    questions: {
      ...stub.questions,
      escalation: during === "ask" ? boom : stub.questions.escalation,
    },
  };
}

test.each([
  ["verify", "verify", "the check crashed"],
  ["notice", "ask", "the template broke"],
  ["ask", "ask", "the question broke"],
] as const)(
  "an effect that throws during %s writes a fault row, and the state stays whole at %s",
  async (during, node, reason) => {
    await using omh = await questing({
      parts: () => throwing(during, reason),
      options: { fix: { maxRounds: 0 } },
      script: { ask: () => ({ kind: "dismissed" }) },
    });

    await omh.driver.emitIdle(conductorIdle());

    const faults = (await omh.rows()).filter((row) => row.kind === "fault");
    expect(faults).toMatchObject([{ during, reason, node: during === "notice" ? "verify" : node }]);
    expect(await quest(omh)).toMatchObject({ node });
  }
);

test("a verify that throws leaves the quest at verify until the user's next prompt takes it back", async () => {
  let runs = 0;
  const parts = withVerify(async () => {
    runs += 1;
    if (runs === 1) throw new Error("the check crashed");
    return joinFacts();
  });
  await using omh = await questing({ parts });

  await omh.driver.emitIdle(conductorIdle());
  await omh.driver.emitIdle(conductorIdle());
  expect(await quest(omh)).toMatchObject({ node: "verify" });
  await omh.driver.emitUserPrompt(userPrompt("Why did it stop?"));
  expect(await quest(omh)).toMatchObject({ node: "build", followUps: ["Why did it stop?"] });
  await omh.driver.emitIdle(conductorIdle());

  expect(await moves(omh)).toEqual([
    "build -idle-> verify",
    "verify -prompted-> build",
    "build -idle-> verify",
    "verify -joined-> ready",
  ]);
  const faults = (await omh.rows()).filter((row) => row.kind === "fault");
  expect(faults).toMatchObject([{ during: "verify", reason: "the check crashed" }]);
});

test("stop() during a long verify aborts it, resolves only once it settles, and nothing is written after", async () => {
  const [running, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const log: string[] = [];
  const parts = withVerify(async (_, signal) => {
    running.resolve();
    await new Promise((aborted) => signal.addEventListener("abort", aborted, { once: true }));
    log.push("verify aborted");
    await release.promise;
    log.push("verify settled");
    return joinFacts();
  });
  await using omh = await questing({ parts });
  void omh.driver.emitIdle(conductorIdle());
  await running.promise;
  const rowsBefore = await omh.rows();

  const stopped = omh.stop().then(() => log.push("stopped"));
  await new Promise((flushed) => setImmediate(flushed));
  expect(log).toEqual(["verify aborted"]);
  release.resolve();
  await stopped;

  expect(log).toEqual(["verify aborted", "verify settled", "stopped"]);
  expect(await omh.rows()).toEqual(rowsBefore);
  expect(await quest(omh)).toMatchObject({ node: "verify" });
});

test("start prunes run files, backups and temp files untouched for 30 days, and keeps a newer one", async () => {
  await using repo = await gitRepo();
  const now = Date.parse("2026-12-14T00:00:00Z");
  const DAY = 24 * 60 * 60 * 1_000;
  const runs = join(repo.path, ".git", "omh", "runs");
  await mkdir(runs, { recursive: true });
  const files = {
    "a.json": now - 31 * DAY,
    "a.invalid.bak": now - 31 * DAY,
    "a.json.9c1d.tmp": now - 31 * DAY,
    "b.json": now - 29 * DAY,
  };
  for (const [name, at] of Object.entries(files)) {
    await writeFile(join(runs, name), "{}");
    await utimes(join(runs, name), at / 1_000, at / 1_000);
  }

  const stop = await start(createFakeHost().host, { directory: repo.path, now: () => now }, []);
  await stop();

  expect(await readdir(runs)).toEqual(["b.json"]);
});
