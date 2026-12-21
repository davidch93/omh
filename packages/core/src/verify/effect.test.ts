import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Ensured, receipts } from "../gate/receipts";
import type { Defect, Receipt, Review } from "../graph/quest";
import { AGENT } from "../host/types";
import { wire } from "../plugin";
import {
  conductorIdle,
  type FakeExec,
  type Started,
  type StartOptions,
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
  const ran = (exit: number, tail = ""): Ensured => {
    const receipt: Receipt = { command: CHECK, exit, tree: "t1", tail, ms: 1, at: 0, by: "omh" };
    return { kind: "receipt", receipt, ran: true };
  };
  const checks = {
    pass: ran(0),
    fail: ran(1, "1 fail"),
    unverified: { kind: "unverified" },
  } as const;
  const defect = (overrides: Partial<Defect> = {}): Defect => ({
    path: "src/a.ts",
    line: 12,
    severity: "blocking",
    why: "drops the last row",
    ...overrides,
  });
  const reviews: Record<string, Review | undefined> = {
    ship: { tree: "t1", verdict: "ship", defects: [defect({ severity: "minor" })] },
    fix: { tree: "t1", verdict: "fix", defects: [defect()] },
    error: { tree: "t1", verdict: "error", defects: [] },
    skipped: undefined,
  };
  const byCheck = joinOf("t1", checks.fail).failure;
  const byCritic = joinOf("t1", checks.pass, reviews.fix).failure;

  test.each([
    { check: "pass", critic: "ship", failure: undefined },
    { check: "pass", critic: "fix", failure: byCritic },
    { check: "pass", critic: "error", failure: undefined },
    { check: "pass", critic: "skipped", failure: undefined },
    { check: "fail", critic: "ship", failure: byCheck },
    { check: "fail", critic: "fix", failure: byCheck },
    { check: "fail", critic: "error", failure: byCheck },
    { check: "fail", critic: "skipped", failure: byCheck },
    { check: "unverified", critic: "ship", failure: undefined },
    { check: "unverified", critic: "fix", failure: byCritic },
    { check: "unverified", critic: "error", failure: undefined },
    { check: "unverified", critic: "skipped", failure: undefined },
  ] as const)("check $check, Critic $critic", ({ check, critic, failure }) => {
    expect(joinOf("t1", checks[check], reviews[critic])).toEqual({
      tree: "t1",
      check,
      critic,
      ranCheck: check !== "unverified",
      ...(failure === undefined ? {} : { failure }),
    });
  });

  test("on a receipt the stop found, says that OMH ran no check", () => {
    const found = { ...ran(0), ran: false } as Ensured;
    expect(joinOf("t1", found)).toEqual({ ...joinOf("t1", checks.pass), ranCheck: false });
  });

  test("the check's failure and the Critic's differ, and neither is empty", () => {
    expect(byCheck).toMatch(/^[0-9a-f]{16}$/);
    expect(byCritic).toMatch(/^[0-9a-f]{16}$/);
    expect(byCheck).not.toBe(byCritic);
  });

  test("a Critic's failure is its blocking defects, in any order and on any line", () => {
    const failureOf = (...defects: Defect[]) =>
      joinOf("t1", checks.pass, { tree: "t1", verdict: "fix", defects }).failure;
    const other = defect({ path: "src/b.ts", why: "leaks the handle" });
    const minor = defect({ severity: "minor", why: "a long name" });

    const first = failureOf(defect(), other);
    expect(failureOf(minor, other, defect({ line: 40 }))).toBe(first);
    expect(failureOf(defect())).not.toBe(first);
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
/** The Conductor runs `command` at the root, and the host reports `exitCode`. */
async function shell(omh: Started, command: string, exitCode = 0): Promise<void> {
  const call = {
    id: randomUUID(),
    step: randomUUID(),
    session: { id: "s1" },
    agent: AGENT.conductor,
    tool: "shell",
    kind: "shell",
    command,
    cwd: omh.repo.path,
  } as const;
  await omh.driver.emitToolBefore(call);
  await omh.driver.emitToolAfter(call, { exitCode, output: "", ms: 1 });
}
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

test("a tree that OMH's own run passed before the stop is verified without a run or a wait, quietly", async () => {
  await using omh = await questing(() => ({ exitCode: 0 }));
  await stop(omh);
  await change(omh, "second");
  await shell(omh, "sed -i s/first/second/ a.ts");
  await stop(omh);
  await change(omh, "first");
  await shell(omh, "git checkout a.ts");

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
  const stopWith = (shells: number) =>
    omh.driver.emitIdle(conductorIdle({ background: { reports: 0, shells } }));
  await stopWith(2);
  await writeFile(join(omh.repo.path, "client.ts"), "generated\n");

  // The dev server still runs, and the codegen's end woke the Conductor, which only replied.
  await stopWith(1);
  await writeFile(join(omh.repo.path, "dev.log"), "GET /\n");
  await stopWith(1);

  expect(felt(omh)).toEqual([VERIFYING, "exec", PASSED, VERIFYING, "exec", PASSED]);
});

test("a Conductor that runs a tool after every green while the tree moves is stopped by the cap", async () => {
  await using omh = await questing(() => ({ exitCode: 0 }), {
    options: { fix: { maxRounds: 2 } },
  });
  await stop(omh);

  for (const line of ["one", "two", "three", "four"]) {
    await writeFile(join(omh.repo.path, "dev.log"), `${line}\n`);
    await shell(omh, "git status --short");
    await stop(omh);
  }

  expect(felt(omh).filter((call) => call === "exec")).toHaveLength(3);
  expect(await quest(omh)).toMatchObject({ node: "ready", reopened: 2 });
});

test("with no check the quest is ready but unverified, and nothing runs", async () => {
  await using omh = await questing(() => FAILS, { options: { check: undefined } });

  await stop(omh);

  expect(felt(omh)).toEqual([VERIFYING, "OMH ! no check it can run, so <tree> is unverified"]);
  expect(await quest(omh)).toMatchObject({ node: "ready" });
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
  await shell(omh, "bun install");
  await shell(omh, CHECK);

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

  await stop(omh);

  expect(felt(omh)).toEqual(asked);
  expect(await quest(omh)).toMatchObject({ node: "build", attempts: { fix: 0 } });
});

test("with escalate on, a red on the 4th round posts diagnosing, not red", async () => {
  let run = 0;
  const names = ["one", "two", "three", "four"];
  await using omh = await questing(() => ({ exitCode: 1, output: `fail: ${names[run++]}\n` }), {
    options: { flags: { escalate: true } },
  });
  for (const text of ["second", "third", "fourth"]) {
    await stop(omh);
    await change(omh, text);
  }

  await stop(omh);

  const notices = felt(omh).filter((call) => call !== "exec" && call !== VERIFYING);
  expect(notices).toEqual([
    red(1),
    red(2),
    red(3),
    "OMH ▸ Fix rounds spent: the Critic is diagnosing",
  ]);
});
