import { describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { keepCheck, readKept } from "../gate/kept-check";
import type { Ensured } from "../gate/own-run";
import { receipts } from "../gate/receipts";
import type { Receipt } from "../graph/quest";
import type { Unsettled } from "../graph/types";
import { wire } from "../plugin";
import {
  conductorIdle,
  type FakeExec,
  ran,
  type Started,
  type StartOptions,
  shell,
  startOnFake,
  userPrompt,
} from "../testing";
import { failureSignature, joinOf } from "./effect";

const CHECK = "bun run check";

describe("failureSignature", () => {
  const run = (seconds: string, clock: string, hash: string, port: number) =>
    [
      "src/step.test.ts:",
      `(fail) a red verify goes back to build [${seconds}ms]`,
      `  at commit ${hash} on port ${port}`,
      "  expected: 3",
      `Ran 120 tests across 30 files. [${seconds}s] (${clock})`,
    ].join("\n");

  test("two failing runs that differ only in timings, hashes and numbers share one", () => {
    expect(failureSignature(run("1.52", "00:01:52", "a3f9c21e", 4001))).toBe(
      failureSignature(run("98.07", "1:02:03.4", "0d4be11", 52000))
    );
  });

  test("another failure differs, and only the last 20 lines count", () => {
    const failure = run("1.52", "00:01:52", "a3f9c21e", 4001);
    expect(failureSignature(failure)).not.toBe(failureSignature(failure.replace("build", "ask")));
    const before = Array.from({ length: 30 }, (_, i) => `noise line ${"x".repeat(i)}`).join("\n");
    const lastTwenty = Array.from({ length: 20 }, (_, i) => `failing line ${"y".repeat(i)}`);
    expect(failureSignature(`${before}\n${lastTwenty.join("\n")}\n\n`)).toBe(
      failureSignature(lastTwenty.join("\n"))
    );
  });
});

describe("joinOf", () => {
  const ran = (exit: number | null, tail = ""): Ensured => {
    const receipt: Receipt = { command: CHECK, exit, tree: "t1", tail, ms: 1, at: 0, by: "omh" };
    return { kind: "receipt", receipt, ran: true };
  };

  test("a pass, a failure with its signature, and no check", () => {
    expect(joinOf("t1", ran(0))).toEqual({ tree: "t1", check: "pass", ranCheck: true });
    expect(joinOf("t1", ran(1, "1 fail"))).toEqual({
      tree: "t1",
      check: "fail",
      ranCheck: true,
      failure: failureSignature("1 fail"),
    });
    expect(joinOf("t1", { kind: "unverified", noCheck: "none" })).toEqual({
      tree: "t1",
      check: "unverified",
      ranCheck: false,
      noCheck: "none",
    });
    expect(joinOf("t1", { kind: "refused", check: CHECK })).toEqual({
      tree: "t1",
      check: "unverified",
      ranCheck: false,
      unsettled: { kind: "refused", check: CHECK },
    });
  });

  test("a pass on files that changed beside it verifies nothing, and names the tree there is now", () => {
    const moved: Unsettled = { kind: "moved", check: CHECK, tree: "t2", files: ["dev.log"] };
    expect(joinOf("t1", moved)).toEqual({
      tree: "t2",
      check: "unverified",
      ranCheck: true,
      unsettled: moved,
    });
  });

  test("a run that did not finish is a failure, not a missing check", () => {
    expect(joinOf("t1", ran(null))).toMatchObject({ check: "fail", failure: failureSignature("") });
  });

  test("on a receipt the stop found, says that OMH ran no check", () => {
    const found = { ...ran(0), ran: false } as Ensured;
    expect(joinOf("t1", found)).toEqual({ tree: "t1", check: "pass", ranCheck: false });
  });
});

/** OMH with its own pieces, and a quest that has changed a file. */
async function questing(
  exec: () => FakeExec | Promise<FakeExec>,
  { options = {}, script = {} }: Pick<StartOptions, "script"> & { options?: object } = {}
): Promise<Started> {
  const omh = await startOnFake({
    modules: [receipts],
    parts: wire,
    options: { check: CHECK, ...options },
    script: { exec, ...script },
  });
  await omh.driver.emitUserPrompt(userPrompt("Fix the failing test"));
  await change(omh, "first");
  return omh;
}

const change = (omh: Started, text: string) =>
  writeFile(join(omh.repo.path, "a.ts"), `// ${text}\n`);
const stop = (omh: Started) => omh.driver.emitIdle(conductorIdle());
const quest = (omh: Started) => omh.ctx.runner.read("s1");
/**
 * Each call OMH made that the user or the machine feels: a notice by its label, marked when it is
 * quiet, or the call.
 */
const felt = (omh: Started) =>
  omh.driver.calls.map((call) => {
    if (call.method !== "postNotice") return call.method;
    const { label, quiet } = call.args[1];
    return `${quiet ? "quiet: " : ""}${label.replace(/\b[0-9a-f]{7}\b/g, "<tree>")}`;
  });

const FAILS: FakeExec = { exitCode: 1, output: "1 fail\n" };
const PASSED = `OMH ✓ ${CHECK} passed on <tree>`;
const VERIFYING = "OMH ▸ verifying <tree>";
const red = (round: number, max = 3) =>
  `OMH ✗ round ${round} of ${max} · ${CHECK} failed on <tree>`;

test("a stop on a changed tree posts verifying, runs the check, then posts its verdict", async () => {
  await using omh = await questing(() => ({ exitCode: 0 }));

  await stop(omh);

  expect(felt(omh)).toEqual([VERIFYING, "exec", PASSED]);
  expect(await quest(omh)).toMatchObject({ node: "ready" });
});

test("a check OMH may not run leaves the stop unverified, once for its tree", async () => {
  await using omh = await questing(() => ({ refused: true }));

  await stop(omh);
  await stop(omh);

  const said = `OMH ! not allowed to run ${CHECK}, so <tree> is unverified`;
  expect(felt(omh)).toEqual([VERIFYING, "exec", said]);
  expect(await quest(omh)).toMatchObject({
    node: "ready",
    receipts: [],
    lastJoin: { check: "unverified" },
  });
});

test("a tree that OMH's own run passed before the stop is verified without a run or a wait, quietly", async () => {
  await using omh = await questing(() => ({ exitCode: 0 }));
  await stop(omh);
  await change(omh, "second");
  await ran(omh, shell(omh, "sed -i s/first/second/ a.ts"));
  await stop(omh);
  await change(omh, "first");
  await ran(omh, shell(omh, "git checkout a.ts"));

  await stop(omh);

  expect(felt(omh).slice(-2)).toEqual([PASSED, `quiet: ${PASSED}`]);
  expect(felt(omh).filter((call) => call === "exec")).toHaveLength(2);
});

test("a check that fixes files and passes goes green on the tree it left, once", async () => {
  let omh: Started | undefined;
  await using started = await questing(async () => {
    if (omh) await change(omh, "formatted");
    return { exitCode: 0 };
  });
  omh = started;

  await stop(omh);
  const green = await quest(omh);
  await stop(omh);

  expect(felt(omh)).toEqual([VERIFYING, "exec", PASSED]);
  expect(green?.readyTree).toBe(green?.receipts[0]?.tree);
  expect(await quest(omh)).toEqual(green);
});

test("a dev server that writes a log into the tree does not loop: each stop after the green does nothing", async () => {
  await using omh = await questing(() => ({ exitCode: 0 }));
  const log = join(omh.repo.path, "dev.log");
  await stop(omh);

  for (const line of ["one", "two", "three"]) {
    await writeFile(log, `${line}\n`);
    await stop(omh);
  }

  expect(felt(omh)).toEqual([VERIFYING, "exec", PASSED]);
  expect(await quest(omh)).toMatchObject({ node: "ready", reopened: 0 });
});

test("a shell the Conductor left running that ends after the green is its work: the tree it left is verified", async () => {
  await using omh = await questing(() => ({ exitCode: 0 }));
  const stopWith = (...shells: string[]) =>
    omh.driver.emitIdle(conductorIdle({ background: { reports: 0, shells } }));
  await stopWith("npm run dev", "npm run codegen");
  await writeFile(join(omh.repo.path, "client.ts"), "generated\n");

  // The dev server still runs, and the codegen's end woke the Conductor, which only replied.
  await stopWith("npm run dev");
  await writeFile(join(omh.repo.path, "dev.log"), "GET /\n");
  await stopWith("npm run dev");

  expect(felt(omh)).toEqual([VERIFYING, "exec", PASSED, VERIFYING, "exec", PASSED]);
});

describe("a stop while the Conductor's own run of the check goes on in the background", () => {
  const beside = (omh: Started, ...shells: string[]) =>
    omh.driver.emitIdle(conductorIdle({ background: { reports: 0, shells } }));

  test("runs and says nothing, and the stop that its end brings runs the check once", async () => {
    await using omh = await questing(() => ({ exitCode: 0 }));

    await beside(omh, "npm run dev", `set -o pipefail; ${CHECK} 2>&1 | tail -20`);
    expect(felt(omh)).toEqual([]);
    expect(await quest(omh)).toMatchObject({ node: "build" });

    await beside(omh, "npm run dev");
    expect(felt(omh)).toEqual([VERIFYING, "exec", PASSED]);
    expect(await quest(omh)).toMatchObject({ node: "ready" });
  });

  test("waits for nothing on a tree that has its pass", async () => {
    await using omh = await questing(() => ({ exitCode: 0 }));
    await ran(omh, shell(omh, CHECK), { exitCode: null });
    await ran(omh, shell(omh, CHECK));

    await beside(omh, CHECK);

    expect(felt(omh)).toEqual([`quiet: ${PASSED}`]);
    expect(await quest(omh)).toMatchObject({ node: "ready" });
  });

  test("keeps a quest with no change open, so a fix of what the run finds is verified", async () => {
    await using omh = await questing(() => ({ exitCode: 0 }));
    await omh.repo.git("clean", "-qf");

    await beside(omh, CHECK);
    await change(omh, "fixed");
    await stop(omh);

    expect(felt(omh)).toEqual([VERIFYING, "exec", PASSED]);
  });

  test("leaves `ready` with work from after the green, and waits at `build`", async () => {
    await using omh = await questing(() => ({ exitCode: 0 }));
    await stop(omh);
    await change(omh, "second");
    await ran(omh, shell(omh, CHECK), { exitCode: null });

    await beside(omh, CHECK);
    expect(felt(omh)).toEqual([VERIFYING, "exec", PASSED]);
    expect(await quest(omh)).toMatchObject({ node: "build" });

    await stop(omh);
    expect(felt(omh).slice(3)).toEqual([VERIFYING, "exec", PASSED]);
  });
});

/** The Conductor sends `line` to the background, where the host stops telling of it. */
async function leaveRunning(omh: Started, line: string): Promise<void> {
  await ran(omh, shell(omh, line), { exitCode: null, output: "moved to the background" });
}

test("beside a dev server that logs into the tree, the first stop runs the check twice and each later one once, and says why nothing is verified", async () => {
  let omh: Started | undefined;
  let lines = 0;
  await using started = await questing(async () => {
    if (omh) await writeFile(join(omh.repo.path, "dev.log"), `${lines++}\n`);
    return { exitCode: 0 };
  });
  omh = started;
  await leaveRunning(omh, "npm run dev");
  const running = conductorIdle({ background: { reports: 0, shells: ["npm run dev"] } });

  await omh.driver.emitIdle(running);
  await omh.driver.emitIdle(running);

  const said = `OMH ! ${CHECK} passed, but dev.log changed while it ran, so <tree> is unverified`;
  expect(felt(omh)).toEqual([VERIFYING, "exec", "exec", said]);
  expect(await quest(omh)).toMatchObject({ node: "ready", receipts: [] });

  await change(omh, "second");
  await ran(omh, shell(omh, "sed -i s/first/second/ a.ts"));
  await omh.driver.emitIdle(running);

  expect(felt(omh).slice(4)).toEqual([VERIFYING, "exec", said]);
});

test("a shell in the background that has ended by the stop costs a check that fixes files no second run", async () => {
  let omh: Started | undefined;
  await using started = await questing(async () => {
    if (omh) await change(omh, "formatted");
    return { exitCode: 0 };
  });
  omh = started;
  await leaveRunning(omh, "npm run codegen");

  await stop(omh);

  expect(felt(omh)).toEqual([VERIFYING, "exec", PASSED]);
});

test("a Conductor that runs a tool after every green while the tree moves is stopped by the cap", async () => {
  await using omh = await questing(() => ({ exitCode: 0 }), {
    options: { fix: { maxRounds: 2 } },
  });
  await stop(omh);

  for (const line of ["one", "two", "three", "four"]) {
    await writeFile(join(omh.repo.path, "dev.log"), `${line}\n`);
    await ran(omh, shell(omh, "git status --short"));
    await stop(omh);
  }

  expect(felt(omh).filter((call) => call === "exec")).toHaveLength(3);
  expect(await quest(omh)).toMatchObject({ node: "ready", reopened: 2 });
});

test("with no check named the quest is ready but unverified: nothing runs, and no notice continues the run", async () => {
  await using omh = await questing(() => FAILS, { options: { check: undefined } });

  await stop(omh);

  expect(felt(omh)).toEqual(["quiet: OMH ▸ no check yet: OMH asks at the next push"]);
  expect(await quest(omh)).toMatchObject({ node: "ready", lastJoin: { check: "unverified" } });
});

test("in a project that the user said has no check, a stop says and runs nothing", async () => {
  await using omh = await questing(() => FAILS, { options: { check: undefined } });
  await keepCheck(omh.ctx.dir, null, 0);

  await stop(omh);

  expect(felt(omh)).toEqual([]);
  expect(await quest(omh)).toMatchObject({ node: "ready", lastJoin: { check: "unverified" } });
});

test("the check that the user named is the stop's, and a red names it and leaves it as it is", async () => {
  await using omh = await questing(() => ({ exitCode: 127, output: "tsc: not found\n" }), {
    options: { check: undefined },
  });
  await keepCheck(omh.ctx.dir, "tsc", 0);

  await stop(omh);

  expect(felt(omh)).toEqual([VERIFYING, "exec", "OMH ✗ round 1 of 3 · tsc failed on <tree>"]);
  expect(await readKept(omh.ctx.dir)).toBe("tsc");
});

test("a stop on the tree of a red join does nothing, and one on a changed tree verifies", async () => {
  let output = "1 fail: a\n";
  await using omh = await questing(() => ({ exitCode: 1, output }));
  await stop(omh);
  const before = felt(omh);

  await stop(omh);
  await stop(omh);

  expect(felt(omh)).toEqual(before);
  expect(await quest(omh)).toMatchObject({ node: "build", attempts: { fix: 1 } });
  output = "1 fail: b\n";
  await change(omh, "second");
  await stop(omh);
  expect(felt(omh)).toEqual([VERIFYING, "exec", red(1), VERIFYING, "exec", red(2)]);
});

test("a red that the Conductor's own run has passed since goes green on the same tree, with no run", async () => {
  await using omh = await questing(() => ({ exitCode: 1, output: "Cannot find module 'zod'\n" }));
  await stop(omh);
  // The fix is outside the tree: `node_modules` is ignored.
  await ran(omh, shell(omh, "bun install"));
  await ran(omh, shell(omh, CHECK));

  await stop(omh);

  expect(felt(omh)).toEqual([VERIFYING, "exec", red(1), `quiet: ${PASSED}`]);
  expect(await quest(omh)).toMatchObject({ node: "ready", attempts: { fix: 0 } });
});

test("in a repo that was already red, the user's next task gets its own rounds, not a question", async () => {
  await using omh = await questing(() => FAILS);
  await stop(omh);
  // The Conductor says the failure is an old one, and the user moves on.
  await stop(omh);
  await omh.driver.emitUserPrompt(userPrompt("That one is known, leave it. Now rename the flag"));
  await change(omh, "second");

  await stop(omh);

  expect(felt(omh)).toEqual([VERIFYING, "exec", red(1), VERIFYING, "exec", red(1)]);
  await change(omh, "third");
  await stop(omh);
  expect(felt(omh).slice(-3)).toEqual([VERIFYING, "exec", "ask"]);
});

test("a repeated failure asks the user, and after Keep fixing a stop with no change asks nothing", async () => {
  await using omh = await questing(() => FAILS, {
    script: { ask: () => ({ kind: "option", id: "continue" }) },
  });
  await stop(omh);
  await change(omh, "second");
  await stop(omh);
  const asked = [
    VERIFYING,
    "exec",
    red(1),
    VERIFYING,
    "exec",
    "ask",
    "OMH ▸ you chose: Keep fixing",
  ];
  expect(felt(omh)).toEqual(asked);
  // The Conductor reads the output in the red notice, and once more in the one of the answer.
  const read = omh.driver.read.flatMap((text) => text.split("\n"));
  expect(read.filter((line) => line.includes("1 fail"))).toEqual(["| 1 fail", "| 1 fail"]);

  await stop(omh);

  expect(felt(omh)).toEqual(asked);
  expect(await quest(omh)).toMatchObject({ node: "build", attempts: { fix: 0 } });
});
