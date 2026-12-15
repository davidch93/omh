import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { treeHash } from "../git";
import { QUEST_LIMITS, type QuestState } from "../graph/quest";
import { AGENT, type ToolCall } from "../host/types";
import {
  type FakeExec,
  type FakeToolResult,
  questState,
  type Started,
  type StartOptions,
  startOnFake,
  userPrompt,
} from "../testing";
import type { TraceRow } from "../trace";
import { createEnsureReceipt, failureSignature, matches, passing, receipts } from "./receipts";

const CHECK = "bun run check";
const repo = { cwd: "/repo", root: "/repo" };

describe("matches", () => {
  test.each([
    [CHECK, "plain"],
    ["  bun   run\tcheck ", "plain"],
    ["cd /repo && bun run check", "plain"],
    ['cd "/repo/" && bun run check', "plain"],
    ["cd . && bun run check", "plain"],
    ["bun run check 2>&1", "plain"],
    ["bun run check >/dev/null 2>&1", "plain"],
    ["bun run check 2>&1 | tail -40", "piped"],
    ["bun run check | tail -n 40", "piped"],
    ["bun run check 2>&1|tail -c 2000", "piped"],
    ["cd /repo && bun run check 2>&1 | tail", "piped"],
  ])("%j counts, %s", (command, form) => {
    expect(matches(command, CHECK, repo)).toBe(form as "plain" | "piped");
  });

  test.each([
    "cd sub && bun run check",
    "cd /elsewhere && bun run check",
    "bun run check | head -40",
    "bun run check | grep FAIL",
    "bun run check | tail -f",
    "bun run check | tail -F",
    "bun run check | tail --follow",
    "bun run check | tail -40 | sh",
    "bun run check; echo done",
    "bun run check || true",
    "bun run check &",
    'bash -c "bun run check"',
    "bun run check:unit",
    "bun run check\nrm -rf dist",
  ])("%j does not count", (command) => {
    expect(matches(command, CHECK, repo)).toBe(false);
  });

  test("a leading cd counts into the root by either of its names", () => {
    const linked = { cwd: "/var/repo", root: "/private/var/repo" };
    expect(matches("cd /private/var/repo && bun run check", CHECK, linked)).toBe("plain");
    expect(matches("cd /var/repo && bun run check", CHECK, linked)).toBe("plain");
  });

  test("checkMatch accepts a whole wrapper command, and nothing chained to it", () => {
    const options = { ...repo, checkMatch: String.raw`\./scripts/check\.sh.*` };
    expect(matches("./scripts/check.sh --fast", CHECK, options)).toBe("plain");
    expect(matches("./scripts/check.sh 2>&1 | tail -20", CHECK, options)).toBe("piped");
    expect(matches(CHECK, CHECK, options)).toBe("plain");
    for (const line of [
      "./scripts/check.sh; rm -rf dist",
      "./scripts/check.sh && git push",
      "./scripts/check.sh || true",
      "./scripts/check.sh $(rm -rf dist)",
      "echo ./scripts/check.sh",
    ]) {
      expect(matches(line, CHECK, options)).toBe(false);
    }
  });
});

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

test("passing: a receipt with exit 0 for exactly that tree", () => {
  const receipt = { command: CHECK, tail: "", ms: 1, at: 0, by: "agent" as const };
  const state = questState({
    receipts: [
      { ...receipt, exit: 0, tree: "t1" },
      { ...receipt, exit: 1, tree: "t2" },
      { ...receipt, exit: null, tree: "t3" },
    ],
  });
  expect(passing(state, "t1")?.exit).toBe(0);
  expect(passing(state, "t2")).toBeUndefined();
  expect(passing(state, "t3")).toBeUndefined();
  expect(passing(state, "t4")).toBeUndefined();
});

/** OMH on the fake host with the receipts module, `check` set and a quest started in `s1`. */
async function questing(options: StartOptions = {}): Promise<Started> {
  const omh = await startOnFake({ modules: [receipts], options: { check: CHECK }, ...options });
  await omh.driver.emitUserPrompt(userPrompt("Fix the failing test"));
  return omh;
}

/** The Conductor's shell call in `s1`, at the repo's top level as the host names it. */
function shell(omh: Started, command: string, overrides: Partial<ToolCall> = {}): ToolCall {
  const call = { id: randomUUID(), session: { id: "s1" }, tool: "shell", agent: AGENT.conductor };
  return { ...call, kind: "shell", command, cwd: omh.repo.path, ...overrides } as ToolCall;
}

/** `call` through both tool hooks, as the host runs it: exit 0 in a second, unless `result` says. */
async function ran(omh: Started, call: ToolCall, result: Partial<FakeToolResult> = {}) {
  const before = await omh.driver.emitToolBefore(call);
  await omh.driver.emitToolAfter(call, { exitCode: 0, output: "", ms: 1_000, ...result });
  return before;
}

const quest = async (omh: Started): Promise<QuestState> => {
  const state = await omh.ctx.runner.read("s1");
  if (state === undefined) throw new Error("no quest in s1");
  return state;
};

async function treeOf(omh: Started): Promise<string> {
  const hashed = await treeHash(omh.ctx.root);
  if (hashed.kind === "failed") throw new Error(hashed.reason);
  return hashed.tree;
}

const receiptRows = async (omh: Started) =>
  (await omh.rows()).filter((row): row is Extract<TraceRow, { kind: "receipt" }> => {
    return row.kind === "receipt";
  });

const execs = (omh: Started) => omh.driver.calls.filter((call) => call.method === "exec");

describe("onToolBefore", () => {
  test("keeps the Conductor's run of the check in the foreground, with pipefail when piped", async () => {
    await using omh = await questing();
    const longer = { kind: "allowed" as const, timeoutMs: 600_000 };
    expect(await omh.driver.emitToolBefore(shell(omh, CHECK))).toEqual(longer);
    expect(await omh.driver.emitToolBefore(shell(omh, `cd ${omh.ctx.root} && ${CHECK}`))).toEqual(
      longer
    );
    expect(await omh.driver.emitToolBefore(shell(omh, `${CHECK} 2>&1 | tail -40`))).toEqual({
      ...longer,
      pipefail: true,
    });
  });

  test("changes nothing for another command, or the check run elsewhere or by another agent", async () => {
    await using omh = await questing();
    await mkdir(join(omh.repo.path, "sub"));
    const elsewhere = [
      shell(omh, "ls"),
      shell(omh, `${CHECK}; echo done`),
      shell(omh, CHECK, { cwd: join(omh.repo.path, "sub") }),
      shell(omh, CHECK, { agent: AGENT.explore }),
      shell(omh, CHECK, { agent: AGENT.plan }),
      shell(omh, CHECK, { session: { id: "h1", parentID: "s1" } }),
    ];
    for (const call of elsewhere) {
      expect(await omh.driver.emitToolBefore(call)).toEqual({ kind: "allowed" });
    }
  });

  test("changes nothing when no check resolves", async () => {
    await using omh = await questing({ options: {} });
    expect(await omh.driver.emitToolBefore(shell(omh, CHECK))).toEqual({ kind: "allowed" });
  });
});

describe("the Conductor's run of the check", () => {
  test("passing, records a receipt on the tree it left, and a counted row", async () => {
    await using omh = await questing({ now: () => 7_000 });
    const call = shell(omh, CHECK);
    await omh.driver.emitToolBefore(call);
    // The check rewrites a file, as a formatter does.
    await writeFile(join(omh.repo.path, "a.ts"), "export const a = 1;\n");
    await omh.driver.emitToolAfter(call, { exitCode: 0, output: "120 pass\n", ms: 2_500 });
    const tree = await treeOf(omh);

    expect((await quest(omh)).receipts).toEqual([
      {
        command: CHECK,
        exit: 0,
        tree,
        tail: "120 pass\n",
        ms: 2_500,
        at: 7_000,
        by: "agent",
        callId: call.id,
      },
    ]);
    expect(await receiptRows(omh)).toEqual([
      {
        v: 1,
        kind: "receipt",
        ts: 7_000,
        session: "s1",
        quest: 1,
        command: CHECK,
        exit: 0,
        tree,
        by: "agent",
        ms: 2_500,
        counted: true,
      },
    ]);
  });

  test("failing, names the tree it started on, so the tree a fixer left is checked again", async () => {
    await using omh = await questing({ script: { exec: () => ({ exitCode: 0, output: "ok" }) } });
    const call = shell(omh, CHECK);
    const started = await treeOf(omh);
    await omh.driver.emitToolBefore(call);
    // A fixer, as pre-commit runs one: it rewrites a file, then fails.
    await writeFile(join(omh.repo.path, "a.ts"), "export const a = 1;\n");
    await omh.driver.emitToolAfter(call, { exitCode: 1, output: "files were modified\n", ms: 1 });
    const left = await treeOf(omh);

    expect((await quest(omh)).receipts.map(({ exit, tree }) => [exit, tree])).toEqual([
      [1, started],
    ]);
    expect((await receiptRows(omh)).map(({ exit, tree }) => [exit, tree])).toEqual([[1, started]]);
    const ensure = createEnsureReceipt(omh.ctx);
    expect(await ensure(await quest(omh), left, effectOf(omh))).toMatchObject({
      receipt: { exit: 0, tree: left, by: "omh" },
    });
    expect(execs(omh)).toHaveLength(1);
  });

  test("failing, names the tree it left when OMH did not see it start", async () => {
    await using omh = await questing();
    await writeFile(join(omh.repo.path, "a.ts"), "export const a = 1;\n");
    await omh.driver.emitToolAfter(shell(omh, CHECK), { exitCode: 1, output: "", ms: 1 });
    expect((await quest(omh)).receipts.map(({ tree }) => tree)).toEqual([await treeOf(omh)]);
  });

  test("keeps the end of the output, cut between characters", async () => {
    await using omh = await questing();
    const output = `${"🧪".repeat(QUEST_LIMITS.tailChars)}done`;
    await ran(omh, shell(omh, CHECK), { exitCode: 1, output });
    const [receipt] = (await quest(omh)).receipts;
    expect([...(receipt?.tail ?? "")]).toHaveLength(QUEST_LIMITS.tailChars);
    expect(receipt?.tail.endsWith("🧪done")).toBe(true);
  });

  test("records nothing when run elsewhere, in another worktree, or by another agent", async () => {
    await using omh = await questing();
    await mkdir(join(omh.repo.path, "sub"));
    await omh.repo.git("commit", "--allow-empty", "-qm", "init");
    const worktree = join(await realpath(join(omh.repo.path, "..")), `wt-${randomUUID()}`);
    await omh.repo.git("worktree", "add", "-q", worktree);
    const elsewhere = [
      shell(omh, CHECK, { cwd: join(omh.repo.path, "sub") }),
      shell(omh, CHECK, { cwd: worktree }),
      shell(omh, CHECK, { agent: AGENT.explore }),
      shell(omh, CHECK, { agent: AGENT.plan }),
      shell(omh, CHECK, { agent: "build" }),
      shell(omh, CHECK, { session: { id: "h1", parentID: "s1" } }),
    ];
    try {
      for (const call of elsewhere) await ran(omh, call);
    } finally {
      await omh.repo.git("worktree", "remove", "--force", worktree);
    }
    expect((await quest(omh)).receipts).toEqual([]);
    expect(await receiptRows(omh)).toEqual([]);
  });

  test("delivered twice, records one receipt", async () => {
    await using omh = await questing();
    const call = shell(omh, CHECK);
    await ran(omh, call);
    await omh.driver.emitToolAfter(call, { exitCode: 0, output: "", ms: 1_000 });
    expect((await quest(omh)).receipts).toHaveLength(1);
    expect(await receiptRows(omh)).toHaveLength(1);
  });

  test("past the cap drops the oldest receipt, and the state saves", async () => {
    await using omh = await questing();
    const calls = Array.from({ length: QUEST_LIMITS.receipts + 1 }, () => shell(omh, CHECK));
    for (const call of calls) await ran(omh, call);
    const kept = (await quest(omh)).receipts.map((receipt) => receipt.callId);
    expect(kept).toEqual(calls.slice(1).map((call) => call.id));
  });

  test("piped under pipefail, records the check's own exit code", async () => {
    await using omh = await questing();
    await ran(omh, shell(omh, `${CHECK} 2>&1 | tail -40`), { exitCode: 3, output: "3 fail\n" });
    expect((await quest(omh)).receipts.map((receipt) => receipt.exit)).toEqual([3]);
    expect((await receiptRows(omh)).map((row) => row.counted)).toEqual([true]);
  });
});

describe("a run of the check that gives no receipt", () => {
  test("piped without pipefail, writes a form row, and ensureReceipt then runs the check once", async () => {
    await using omh = await questing({ script: { exec: () => ({ exitCode: 1, output: "fail" }) } });
    omh.driver.setPipefail(false);
    const command = `${CHECK} 2>&1 | tail -40`;
    await ran(omh, shell(omh, command), { exitCode: 0, ms: 900 });
    const tree = await treeOf(omh);

    expect((await quest(omh)).receipts).toEqual([]);
    expect(await receiptRows(omh)).toEqual([
      expect.objectContaining({
        command,
        exit: 0,
        tree,
        by: "agent",
        ms: 900,
        counted: false,
        reason: "form",
      }),
    ]);
    const ensure = createEnsureReceipt(omh.ctx);
    const effect = effectOf(omh);
    await ensure(await quest(omh), tree, effect);
    await ensure(await quest(omh), tree, effect);
    expect(execs(omh)).toHaveLength(1);
  });

  test("with no exit code, writes a no-exit row, and ensureReceipt then runs the check once", async () => {
    await using omh = await questing({ script: { exec: () => ({ exitCode: 0, output: "ok" }) } });
    await ran(omh, shell(omh, CHECK), { exitCode: null, output: "", ms: null });
    const tree = await treeOf(omh);

    expect((await quest(omh)).receipts).toEqual([]);
    expect(await receiptRows(omh)).toEqual([
      expect.objectContaining({ exit: null, tree, ms: 0, counted: false, reason: "no-exit" }),
    ]);
    const ensure = createEnsureReceipt(omh.ctx);
    const first = await ensure(await quest(omh), tree, effectOf(omh));
    expect(await ensure(await quest(omh), tree, effectOf(omh))).toEqual(first);
    expect(execs(omh)).toHaveLength(1);
  });

  test("in a form matches rejects, writes a form row with the tree", async () => {
    await using omh = await questing();
    const rejected = [
      `${CHECK}; echo done`,
      `${CHECK} || true`,
      `${CHECK} | grep FAIL`,
      `cd sub && ${CHECK}`,
    ];
    for (const command of rejected) await ran(omh, shell(omh, command), { exitCode: 0 });
    await ran(omh, shell(omh, "ls && bun run check:unit"));
    const tree = await treeOf(omh);

    expect((await quest(omh)).receipts).toEqual([]);
    expect(await receiptRows(omh)).toEqual(
      rejected.map((command) =>
        expect.objectContaining({ command, tree, counted: false, reason: "form" })
      )
    );
  });
});

const effectOf = (omh: Started, signal = new AbortController().signal) => ({
  signal,
  update: (fn: (s: QuestState) => QuestState) => omh.ctx.runner.update("s1", fn),
});

describe("ensureReceipt", () => {
  test("returns the tree's passing receipt, else its failing one, without running", async () => {
    await using omh = await questing();
    const base = { command: CHECK, tail: "", ms: 1, at: 0, by: "agent" as const };
    const state = questState({
      receipts: [
        { ...base, exit: 1, tree: "t1" },
        { ...base, exit: 0, tree: "t1" },
        { ...base, exit: 2, tree: "t2" },
        { ...base, exit: 1, tree: "t2", callId: "latest" },
      ],
    });
    const ensure = createEnsureReceipt(omh.ctx);
    expect(await ensure(state, "t1", effectOf(omh))).toMatchObject({ receipt: { exit: 0 } });
    expect(await ensure(state, "t2", effectOf(omh))).toMatchObject({
      receipt: { callId: "latest" },
    });
    expect(execs(omh)).toEqual([]);
  });

  test("with none, runs the check once in the root, and records it as OMH's", async () => {
    const exec = (): FakeExec => ({ exitCode: 1, output: "2 fail\n", ms: 4_000 });
    await using omh = await questing({ now: () => 9_000, script: { exec } });
    const tree = await treeOf(omh);
    const ensure = createEnsureReceipt(omh.ctx);
    const receipt = {
      command: CHECK,
      exit: 1,
      tree,
      tail: "2 fail\n",
      ms: 4_000,
      at: 9_000,
      by: "omh" as const,
    };

    expect(await ensure(await quest(omh), tree, effectOf(omh))).toEqual({
      kind: "receipt",
      receipt,
    });
    expect(execs(omh).map((call) => call.args.slice(0, 1))).toEqual([[CHECK]]);
    expect(execs(omh)[0]?.args[1]).toMatchObject({ cwd: omh.ctx.root, timeoutMs: 600_000 });
    expect((await quest(omh)).receipts).toEqual([receipt]);
    expect(await receiptRows(omh)).toEqual([
      expect.objectContaining({
        command: CHECK,
        exit: 1,
        tree,
        by: "omh",
        ms: 4_000,
        counted: true,
      }),
    ]);
  });

  test("runs the check at most once per tree, across two concurrent calls and a later one", async () => {
    const held = Promise.withResolvers<FakeExec>();
    await using omh = await questing({ script: { exec: () => held.promise } });
    const tree = await treeOf(omh);
    const ensure = createEnsureReceipt(omh.ctx);
    const state = await quest(omh);

    const both = Promise.all([
      ensure(state, tree, effectOf(omh)),
      ensure(state, tree, effectOf(omh)),
    ]);
    held.resolve({ exitCode: 0, output: "ok" });
    const [first, second] = await both;
    expect(second).toEqual(first);
    expect(await ensure(await quest(omh), tree, effectOf(omh))).toEqual(first);
    expect(execs(omh)).toHaveLength(1);
    expect((await quest(omh)).receipts).toHaveLength(1);
  });

  test("a run past checkTimeoutMs records exit null, which fails", async () => {
    await using omh = await questing({
      options: { check: CHECK, checkTimeoutMs: 1_000 },
      script: { exec: () => ({ exitCode: 0, output: "slow", ms: 5_000 }) },
    });
    const tree = await treeOf(omh);
    const ensure = createEnsureReceipt(omh.ctx);
    expect(await ensure(await quest(omh), tree, effectOf(omh))).toMatchObject({
      receipt: { exit: null, tree },
    });
    expect(passing(await quest(omh), tree)).toBeUndefined();
  });

  test("a passing run names the tree it left, and a failing one the tree it started on", async () => {
    let exitCode = 0;
    await using omh = await questing({
      script: {
        exec: async (_, { cwd }) => {
          // The check fixes a file, as a formatter does.
          await writeFile(join(cwd, `fixed-${exitCode}.ts`), "export {};\n");
          return { exitCode };
        },
      },
    });
    const ensure = createEnsureReceipt(omh.ctx);
    const passed = await ensure(await quest(omh), await treeOf(omh), effectOf(omh));
    const left = await treeOf(omh);
    expect(passed).toMatchObject({ receipt: { exit: 0, tree: left } });
    expect(await ensure(await quest(omh), left, effectOf(omh))).toEqual(passed);

    exitCode = 1;
    await writeFile(join(omh.repo.path, "b.ts"), "export const b = 2;\n");
    const started = await treeOf(omh);
    const failed = await ensure(await quest(omh), started, effectOf(omh));
    expect(failed).toMatchObject({ receipt: { exit: 1, tree: started } });
    expect(await treeOf(omh)).not.toBe(started);
    expect(execs(omh)).toHaveLength(2);
  });

  test("aborted, records nothing", async () => {
    const held = Promise.withResolvers<FakeExec>();
    await using omh = await questing({ script: { exec: () => held.promise } });
    const controller = new AbortController();
    const ensure = createEnsureReceipt(omh.ctx);
    const pending = ensure(await quest(omh), await treeOf(omh), effectOf(omh, controller.signal));
    controller.abort();
    expect(await pending).toEqual({ kind: "aborted" });
    expect((await quest(omh)).receipts).toEqual([]);
    expect(await receiptRows(omh)).toEqual([]);
  });

  test("with no check, the work is unverified and nothing runs", async () => {
    await using omh = await questing({ options: {} });
    const ensure = createEnsureReceipt(omh.ctx);
    expect(await ensure(await quest(omh), await treeOf(omh), effectOf(omh))).toEqual({
      kind: "unverified",
    });
    expect(execs(omh)).toEqual([]);
  });
});
