import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { treeHash } from "../git";
import { passing, QUEST_LIMITS, type QuestState } from "../graph/quest";
import type { HostPort } from "../host/port";
import { AGENT } from "../host/types";
import { wire } from "../plugin";
import {
  conductorIdle,
  type FakeExec,
  questState,
  ran,
  type Started,
  type StartOptions,
  shell,
  startOnFake,
  userPrompt,
} from "../testing";
import type { RowOf } from "../trace/rows";
import { keepCheck, readKept } from "./kept-check";
import { createEnsureReceipt, receipts } from "./receipts";

const CHECK = "bun run check";
/** What a receipt names when the `check` option gives `CHECK`. */
const OF_CHECK = { command: CHECK, source: "option" } as const;

/** OMH on the fake host with the receipts module, `check` set and a quest started in `s1`. */
async function questing(options: StartOptions = {}): Promise<Started> {
  const omh = await startOnFake({ modules: [receipts], options: { check: CHECK }, ...options });
  await omh.driver.emitUserPrompt(userPrompt("Fix the failing test"));
  return omh;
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
  (await omh.rows()).filter((row): row is RowOf<"receipt"> => {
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
    for (const line of [`${CHECK} 2>&1 | tail -40`, `ls; ${CHECK} | grep pass`]) {
      expect(await omh.driver.emitToolBefore(shell(omh, line))).toEqual({
        ...longer,
        pipefail: true,
      });
    }
  });

  test("joins the git commands after the check to it with &&", async () => {
    await using omh = await questing();
    const typed = `${CHECK} | tail -8; git status --short`;
    expect(await omh.driver.emitToolBefore(shell(omh, typed))).toEqual({
      kind: "allowed",
      timeoutMs: 600_000,
      pipefail: true,
      command: `${CHECK} | tail -8 && git status --short`,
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
        check: OF_CHECK,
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

  test("at the end of a line that edits first, passing, records the check alone on the tree the line left", async () => {
    await using omh = await questing();
    const command = `sed -i s/a/b/ a.ts\n${CHECK} 2>&1 | grep -E "pass|fail" | head -20`;
    const call = shell(omh, command);
    await omh.driver.emitToolBefore(call);
    await writeFile(join(omh.repo.path, "a.ts"), "export const b = 1;\n");
    await omh.driver.emitToolAfter(call, { exitCode: 0, output: "120 pass\n", ms: 1_000 });
    const tree = await treeOf(omh);

    expect((await quest(omh)).receipts).toMatchObject([{ command: CHECK, exit: 0, tree }]);
    expect(await receiptRows(omh)).toMatchObject([{ command, exit: 0, tree, counted: true }]);
  });

  test.each(["; ", " && ", "\n"])(
    "with a git command after it and %j between, passing, is a receipt, so the next stop runs nothing",
    async (separator) => {
      await using omh = await questing({ parts: wire });
      const command = `${CHECK} 2>&1 | tail -8${separator}git status --short`;
      await writeFile(join(omh.repo.path, "a.ts"), "export const a = 1;\n");
      await ran(omh, shell(omh, command));
      await omh.driver.emitIdle(conductorIdle());

      const tree = await treeOf(omh);
      expect(await quest(omh)).toMatchObject({
        node: "ready",
        receipts: [{ command: CHECK, exit: 0, tree, by: "agent" }],
      });
      expect(execs(omh)).toEqual([]);
      expect(await receiptRows(omh)).toMatchObject([{ command, tree, counted: true }]);
    }
  );

  const COMMITTING = `${CHECK} | tail -6 && git add -A && git commit -m "Add a" && git log -1`;

  test("with a commit after it, is a receipt on the tree of that commit", async () => {
    await using omh = await questing();
    await writeFile(join(omh.repo.path, "a.ts"), "export const a = 1;\n");
    const call = shell(omh, COMMITTING);
    await omh.driver.emitToolBefore(call);
    await omh.repo.git("add", "-A");
    await omh.repo.git("commit", "-qm", "Add a");
    await omh.driver.emitToolAfter(call, { exitCode: 0, output: "120 pass\n", ms: 1_000 });

    const tree = (await omh.repo.git("rev-parse", "HEAD^{tree}")).trim();
    expect((await quest(omh)).receipts).toMatchObject([{ command: CHECK, exit: 0, tree }]);
  });

  test("with a commit whose hook changed a file, is no receipt: the check never saw that", async () => {
    await using omh = await questing();
    const file = join(omh.repo.path, "a.ts");
    await writeFile(file, "export const a=1\n");
    const hook = join(omh.repo.path, ".git", "hooks", "pre-commit");
    await writeFile(hook, "#!/bin/sh\necho 'export const a = 1;' > a.ts && git add a.ts\n");
    await chmod(hook, 0o755);
    const call = shell(omh, COMMITTING);
    await omh.driver.emitToolBefore(call);
    await omh.repo.git("add", "-A");
    await omh.repo.git("commit", "-qm", "Add a");
    await omh.driver.emitToolAfter(call, { exitCode: 0, output: "120 pass\n", ms: 1_000 });

    expect(await readFile(file, "utf8")).toBe("export const a = 1;\n");
    expect((await quest(omh)).receipts).toEqual([]);
    expect(await receiptRows(omh)).toMatchObject([
      { command: COMMITTING, exit: 0, tree: await treeOf(omh), counted: false, reason: "form" },
    ]);
  });

  test("with a commit after it, is no receipt when git could not hash the tree it started on", async () => {
    await using omh = await questing();
    const call = shell(omh, COMMITTING);
    const [git, away] = [join(omh.repo.path, ".git"), join(omh.repo.path, ".git-away")];
    await rename(git, away);
    await omh.driver.emitToolBefore(call);
    await rename(away, git);
    await omh.driver.emitToolAfter(call, { exitCode: 0, output: "120 pass\n", ms: 1_000 });

    expect((await quest(omh)).receipts).toEqual([]);
    expect(await receiptRows(omh)).toMatchObject([{ exit: 0, counted: false, reason: "form" }]);
  });

  test.each([0, 3])(
    "after the agent's own pipefail, records the check's exit code, %d, and the check alone",
    async (exitCode) => {
      await using omh = await questing();
      const command = `set -o pipefail; ${CHECK} 2>&1 | tail -n 40`;
      await ran(omh, shell(omh, command), { exitCode });
      expect((await quest(omh)).receipts).toMatchObject([{ command: CHECK, exit: exitCode }]);
      expect(await receiptRows(omh)).toMatchObject([{ command, exit: exitCode, counted: true }]);
    }
  );

  test("is a receipt when AGENTS.md has a comment after the check, so the next stop runs nothing", async () => {
    await using omh = await questing({ options: {}, parts: wire });
    const agents = "## Checks\n\n```sh\nbun run check   # what CI runs\n```\n";
    await writeFile(join(omh.repo.path, "AGENTS.md"), agents);
    await ran(omh, shell(omh, CHECK));
    await omh.driver.emitIdle(conductorIdle());

    expect(await quest(omh)).toMatchObject({
      node: "ready",
      receipts: [{ command: CHECK, exit: 0, tree: await treeOf(omh), by: "agent" }],
    });
    expect(execs(omh)).toEqual([]);
  });
});

describe("a run of the check that gives no receipt", () => {
  test.each([
    `${CHECK} 2>&1 | tail -40`,
    `ls; ${CHECK} 2>&1 | grep pass`,
    `${CHECK} | tail -8; git status`,
    `set -o pipefail; ${CHECK}`,
  ])(
    "%j without pipefail, writes a form row, and ensureReceipt then runs the check once",
    async (command) => {
      await using omh = await questing({
        script: { exec: () => ({ exitCode: 1, output: "fail" }) },
      });
      omh.driver.setPipefail(false);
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
    }
  );

  test("with no exit code, writes a no-exit row, and ensureReceipt then runs the check once", async () => {
    await using omh = await questing({ script: { exec: () => ({ exitCode: 0, output: "ok" }) } });
    await ran(omh, shell(omh, CHECK), { exitCode: null, output: "", ms: null });
    const tree = await treeOf(omh);

    expect((await quest(omh)).receipts).toEqual([]);
    expect(await receiptRows(omh)).toEqual([
      expect.objectContaining({ exit: null, tree, ms: 0, counted: false, reason: "no-exit" }),
    ]);
    const ensure = createEnsureReceipt(omh.ctx);
    await ensure(await quest(omh), tree, effectOf(omh));
    await ensure(await quest(omh), tree, effectOf(omh));
    expect(execs(omh)).toHaveLength(1);
  });

  test.each([`${CHECK} | grep FAIL`, `${CHECK} | tail -8; git status --short`])(
    "%j that fails writes a form row, since another command may have failed",
    async (command) => {
      await using omh = await questing();
      await ran(omh, shell(omh, command), { exitCode: 1 });
      const tree = await treeOf(omh);

      expect((await quest(omh)).receipts).toEqual([]);
      expect(await receiptRows(omh)).toMatchObject([
        { command, exit: 1, tree, counted: false, reason: "form" },
      ]);
    }
  );

  test("in a form that does not count, writes a form row with the tree", async () => {
    await using omh = await questing();
    const rejected = [
      `${CHECK}; echo done`,
      `${CHECK} || true`,
      `${CHECK} | head -5`,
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

  test("in a form that does not count, writes a form row for a check of two commands, and none for a part of it", async () => {
    const check = "bun run lint && bun run check";
    await using omh = await questing({ options: { check } });
    await ran(omh, shell(omh, `${check}; echo done`));
    await ran(omh, shell(omh, "bun run lint"));
    await ran(omh, shell(omh, "bun run lint; bun run check"));

    expect(await receiptRows(omh)).toMatchObject([
      { command: `${check}; echo done`, counted: false, reason: "form" },
    ]);
  });
});

const effectOf = (omh: Started, signal = new AbortController().signal) => ({
  signal,
  update: (fn: (s: QuestState) => QuestState) => omh.ctx.runner.update("s1", fn),
});

describe("ensureReceipt", () => {
  test("returns the tree's passing receipt, even before a later failure, else its latest failing one, without running", async () => {
    await using omh = await questing();
    const base = { command: CHECK, tail: "", ms: 1, at: 0, by: "agent" as const, check: OF_CHECK };
    const state = questState({
      receipts: [
        { ...base, exit: 1, tree: "t1" },
        { ...base, exit: 0, tree: "t1" },
        { ...base, exit: 1, tree: "t1" },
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
      check: OF_CHECK,
    };

    expect(await ensure(await quest(omh), tree, effectOf(omh))).toEqual({
      kind: "receipt",
      receipt,
      ran: true,
    });
    expect(execs(omh).map((call) => call.args.slice(0, 1))).toEqual([[CHECK]]);
    expect(execs(omh)[0]?.args[1]).toMatchObject({
      cwd: omh.ctx.root,
      timeoutMs: 600_000,
      session: { id: (await quest(omh)).session },
    });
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
    expect(first).toMatchObject({ receipt: { tree }, ran: true });
    expect(second).toEqual(first);
    const later = await ensure(await quest(omh), tree, effectOf(omh));
    expect(later).toMatchObject({ ...first, ran: false });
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
    const found = await ensure(await quest(omh), left, effectOf(omh));
    expect(found).toMatchObject({ ...passed, ran: false });

    exitCode = 1;
    await writeFile(join(omh.repo.path, "b.ts"), "export const b = 2;\n");
    const started = await treeOf(omh);
    const failed = await ensure(await quest(omh), started, effectOf(omh));
    expect(failed).toMatchObject({ receipt: { exit: 1, tree: started } });
    expect(await treeOf(omh)).not.toBe(started);
    expect(execs(omh)).toHaveLength(2);
  });

  test("a run the host did not allow records nothing, and names the check", async () => {
    await using omh = await questing({ script: { exec: () => ({ refused: true }) } });
    const ensure = createEnsureReceipt(omh.ctx);
    const refused = await ensure(await quest(omh), await treeOf(omh), effectOf(omh));
    expect(refused).toEqual({ kind: "refused", check: CHECK });
    expect((await quest(omh)).receipts).toEqual([]);
    expect(await receiptRows(omh)).toEqual([]);
  });

  test("aborted while the host asks the user for its permission, is no refusal", async () => {
    await using omh = await questing();
    const controller = new AbortController();
    const exec: HostPort["exec"] = async () => {
      controller.abort();
      return { kind: "refused" };
    };
    const ensure = createEnsureReceipt({ ...omh.ctx, host: { ...omh.ctx.host, exec } });
    const effect = effectOf(omh, controller.signal);
    expect(await ensure(await quest(omh), await treeOf(omh), effect)).toEqual({ kind: "aborted" });
    expect(await receiptRows(omh)).toEqual([]);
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

  test("a call that shares a run another call's abort ends runs the check itself", async () => {
    const started = Promise.withResolvers<void>();
    let runs = 0;
    const exec = () => {
      runs += 1;
      if (runs > 1) return { exitCode: 1, output: "2 fail\n" };
      started.resolve();
      return new Promise<never>(() => {});
    };
    await using omh = await questing({ script: { exec } });
    const [tree, state] = [await treeOf(omh), await quest(omh)];
    const interrupted = new AbortController();
    const ensure = createEnsureReceipt(omh.ctx);

    const first = ensure(state, tree, effectOf(omh, interrupted.signal));
    await started.promise;
    const second = ensure(state, tree, effectOf(omh));
    interrupted.abort();

    expect(await first).toEqual({ kind: "aborted" });
    expect(await second).toMatchObject({ kind: "receipt", receipt: { exit: 1, tree } });
    expect(runs).toBe(2);
  });

  test("with no check, the work is unverified and nothing runs, and it says if the user knows of none", async () => {
    await using omh = await questing({ options: {} });
    const ensure = createEnsureReceipt(omh.ctx);
    const ensured = async () => ensure(await quest(omh), await treeOf(omh), effectOf(omh));
    expect(await ensured()).toEqual({ kind: "unverified", noCheck: "unnamed" });
    await keepCheck(omh.ctx.dir, null, 0);
    expect(await ensured()).toEqual({ kind: "unverified", noCheck: "none" });
    expect(execs(omh)).toEqual([]);
  });

  test("the user's kept answer is the check, in OMH's run and in the Conductor's, and each receipt says so", async () => {
    await using omh = await questing({
      options: {},
      script: { exec: () => ({ exitCode: 127, output: "tsc: not found\n" }) },
    });
    await keepCheck(omh.ctx.dir, CHECK, 0);
    const check = { command: CHECK, source: "kept" } as const;
    const ensure = createEnsureReceipt(omh.ctx);

    const failed = await ensure(await quest(omh), await treeOf(omh), effectOf(omh));
    expect(failed).toMatchObject({ receipt: { command: CHECK, exit: 127, check } });
    const call = shell(omh, CHECK);
    await omh.driver.emitToolBefore(call);
    await omh.driver.emitToolAfter(call, { exitCode: 0, output: "", ms: 1 });

    expect((await quest(omh)).receipts).toMatchObject([
      { by: "omh", exit: 127, check },
      { by: "agent", exit: 0, check },
    ]);
    expect(await readKept(omh.ctx.dir)).toBe(CHECK);
  });

  test("a run of another check speaks for no tree of this one, a pass or a red, and gives way to its run", async () => {
    await using omh = await questing({ options: {}, script: { exec: () => ({ exitCode: 1 }) } });
    const ensure = createEnsureReceipt(omh.ctx);
    const ensured = async () => ensure(await quest(omh), await treeOf(omh), effectOf(omh));
    const held = async () =>
      (await quest(omh)).receipts.map(({ command, exit }) => [command, exit]);
    await keepCheck(omh.ctx.dir, "make lint", 0);
    await ran(omh, shell(omh, "make lint"));
    expect(await ensured()).toMatchObject({ ran: false, receipt: { command: "make lint" } });

    await keepCheck(omh.ctx.dir, null, 0);
    expect(await ensured()).toEqual({ kind: "unverified", noCheck: "none" });
    expect(await held()).toEqual([["make lint", 0]]);

    await keepCheck(omh.ctx.dir, CHECK, 0);
    expect(await ensured()).toMatchObject({ ran: true, receipt: { command: CHECK, exit: 1 } });
    expect(await held()).toEqual([[CHECK, 1]]);
    expect(await ensured()).toMatchObject({ ran: false, receipt: { command: CHECK, exit: 1 } });
  });

  test("a receipt saved without its check counts for none, so OMH runs it once more", async () => {
    await using omh = await questing({ script: { exec: () => ({ exitCode: 0 }) } });
    await ran(omh, shell(omh, CHECK));
    await omh.ctx.runner.update("s1", (s) => ({
      ...s,
      receipts: s.receipts.map(({ check, ...before }) => before),
    }));

    const ensured = await createEnsureReceipt(omh.ctx)(
      await quest(omh),
      await treeOf(omh),
      effectOf(omh)
    );
    expect(ensured).toMatchObject({ ran: true, receipt: { by: "omh" } });
  });
});
