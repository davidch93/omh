import { describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { passing, type QuestState } from "../graph/quest";
import type { HostPort } from "../host/port";
import {
  callsTo,
  effectOf,
  type FakeExec,
  questOf,
  questState,
  ran,
  rowsOf,
  shell,
  treeOf,
} from "../testing";
import { CHECK, OF_CHECK, questing } from "../testing/gate";
import { keepCheck, readKept } from "./kept-check";
import { createEnsureReceipt } from "./own-run";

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
    expect(callsTo(omh, "exec")).toEqual([]);
  });

  test("with none, runs the check once in the root, and records it as OMH's", async () => {
    const exec = (): FakeExec => ({ exitCode: 1, output: "2 fail\n", ms: 4_000 });
    await using omh = await questing({ now: () => 9_000, script: { exec } });
    const tree = await treeOf(omh.ctx.root);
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

    expect(await ensure(await questOf(omh), tree, effectOf(omh))).toEqual({
      kind: "receipt",
      receipt,
      ran: true,
    });
    expect(callsTo(omh, "exec").map((call) => call.args.slice(0, 1))).toEqual([[CHECK]]);
    expect(callsTo(omh, "exec")[0]?.args[1]).toMatchObject({
      cwd: omh.ctx.root,
      timeoutMs: 600_000,
      session: { id: (await questOf(omh)).session },
    });
    expect((await questOf(omh)).receipts).toEqual([receipt]);
    expect(await rowsOf(omh, "receipt")).toEqual([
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
    const tree = await treeOf(omh.ctx.root);
    const ensure = createEnsureReceipt(omh.ctx);
    const state = await questOf(omh);

    const both = Promise.all([
      ensure(state, tree, effectOf(omh)),
      ensure(state, tree, effectOf(omh)),
    ]);
    held.resolve({ exitCode: 0, output: "ok" });
    const [first, second] = await both;
    expect(first).toMatchObject({ receipt: { tree }, ran: true });
    expect(second).toEqual(first);
    const later = await ensure(await questOf(omh), tree, effectOf(omh));
    expect(later).toMatchObject({ ...first, ran: false });
    expect(callsTo(omh, "exec")).toHaveLength(1);
    expect((await questOf(omh)).receipts).toHaveLength(1);
  });

  test("a run past checkTimeoutMs records exit null, which fails", async () => {
    await using omh = await questing({
      options: { check: CHECK, checkTimeoutMs: 1_000 },
      script: { exec: () => ({ exitCode: 0, output: "slow", ms: 5_000 }) },
    });
    const tree = await treeOf(omh.ctx.root);
    const ensure = createEnsureReceipt(omh.ctx);
    expect(await ensure(await questOf(omh), tree, effectOf(omh))).toMatchObject({
      receipt: { exit: null, tree },
    });
    expect(passing(await questOf(omh), tree)).toBeUndefined();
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
    const passed = await ensure(await questOf(omh), await treeOf(omh.ctx.root), effectOf(omh));
    const left = await treeOf(omh.ctx.root);
    expect(passed).toMatchObject({ receipt: { exit: 0, tree: left } });
    const found = await ensure(await questOf(omh), left, effectOf(omh));
    expect(found).toMatchObject({ ...passed, ran: false });

    exitCode = 1;
    await writeFile(join(omh.repo.path, "b.ts"), "export const b = 2;\n");
    const started = await treeOf(omh.ctx.root);
    const failed = await ensure(await questOf(omh), started, effectOf(omh));
    expect(failed).toMatchObject({ receipt: { exit: 1, tree: started } });
    expect(await treeOf(omh.ctx.root)).not.toBe(started);
    expect(callsTo(omh, "exec")).toHaveLength(2);
  });

  describe("beside something else that changes the files", () => {
    /**
     * A quest whose runs of the check each go as `runs` says, in order: the file is changed while it
     * goes on, and then it exits. A call of another session is at work beside each, except `alone`. One
     * that `runs` leaves out empties the file and passes.
     */
    async function moving(
      runs: { text: string; exitCode: number; alone?: true }[],
      lastJoin?: QuestState["lastJoin"]
    ) {
      let count = 0;
      const omh = await questing({
        script: {
          exec: async (_, { cwd }) => {
            const { text, exitCode, alone } = runs[count++] ?? { text: "", exitCode: 0 };
            if (!alone) await ran(omh, shell(omh, "make", { session: { id: "s2" } }));
            await writeFile(join(cwd, "a.ts"), text);
            return { exitCode };
          },
        },
      });
      const state = { ...(await questOf(omh)), lastJoin };
      const start = await treeOf(omh.ctx.root);
      const ensured = await createEnsureReceipt(omh.ctx)(state, start, effectOf(omh));
      const rows = (await rowsOf(omh, "receipt")).map((row) =>
        row.counted ? "counted" : row.reason
      );
      return { omh, start, ensured, left: await treeOf(omh.ctx.root), rows };
    }

    test("a pass runs once more, on what is there now, and the receipt is the second run's", async () => {
      const { omh, ensured, left, rows } = await moving([
        { text: "1\n", exitCode: 0 },
        { text: "1\n", exitCode: 0 },
      ]);
      await using _ = omh;
      expect(ensured).toMatchObject({ kind: "receipt", receipt: { exit: 0, tree: left } });
      expect((await questOf(omh)).receipts).toMatchObject([{ exit: 0, tree: left }]);
      expect(rows).toEqual(["moved", "counted"]);
    });

    test("a second run that fails is the receipt, on the tree it started on", async () => {
      const { omh, start, ensured, left, rows } = await moving([
        { text: "1\n", exitCode: 0 },
        { text: "1\n", exitCode: 1 },
      ]);
      await using _ = omh;
      expect(left).not.toBe(start);
      expect(ensured).toMatchObject({ kind: "receipt", receipt: { exit: 1, tree: left } });
      expect(rows).toEqual(["moved", "counted"]);
    });

    test("a second pass that the check itself fixed files in, alone, counts", async () => {
      const { omh, ensured, left, rows } = await moving([
        { text: "1\n", exitCode: 0 },
        { text: "2\n", exitCode: 0, alone: true },
      ]);
      await using _ = omh;
      expect(ensured).toMatchObject({ kind: "receipt", receipt: { exit: 0, tree: left } });
      expect(rows).toEqual(["moved", "counted"]);
    });

    test("a second pass that counts for no tree either is no receipt, and there is no third run", async () => {
      const { omh, ensured, left, rows } = await moving([
        { text: "1\n", exitCode: 0 },
        { text: "2\n", exitCode: 0 },
      ]);
      await using _ = omh;
      expect(ensured).toEqual({ kind: "moved", check: CHECK, tree: left, files: ["a.ts"] });
      expect((await questOf(omh)).receipts).toEqual([]);
      expect(rows).toEqual(["moved", "moved"]);
      expect(callsTo(omh, "exec")).toHaveLength(2);
    });

    test("after a stop where the second run met the same, there is one run alone", async () => {
      const last = { tree: "t0", check: "unverified", toolCalls: 0 } as const;
      const once = await moving([{ text: "1\n", exitCode: 0 }], { ...last, moved: true });
      await using _ = once.omh;
      expect(once.ensured).toMatchObject({ kind: "moved", tree: once.left, files: ["a.ts"] });
      expect(once.rows).toEqual(["moved"]);

      const twice = await moving([{ text: "1\n", exitCode: 0 }], last);
      await using __ = twice.omh;
      expect(callsTo(twice.omh, "exec")).toHaveLength(2);
    });

    test("a failure is not run again, and names the tree it started on", async () => {
      const { omh, start, ensured, rows } = await moving([{ text: "1\n", exitCode: 1 }]);
      await using _ = omh;
      expect(ensured).toMatchObject({ kind: "receipt", receipt: { exit: 1, tree: start } });
      expect(rows).toEqual(["counted"]);
      expect(callsTo(omh, "exec")).toHaveLength(1);
    });
  });

  test("a run the host did not allow records nothing, and names the check", async () => {
    await using omh = await questing({ script: { exec: () => ({ refused: true }) } });
    const ensure = createEnsureReceipt(omh.ctx);
    const refused = await ensure(await questOf(omh), await treeOf(omh.ctx.root), effectOf(omh));
    expect(refused).toEqual({ kind: "refused", check: CHECK });
    expect((await questOf(omh)).receipts).toEqual([]);
    expect(await rowsOf(omh, "receipt")).toEqual([]);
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
    expect(await ensure(await questOf(omh), await treeOf(omh.ctx.root), effect)).toEqual({
      kind: "aborted",
    });
    expect(await rowsOf(omh, "receipt")).toEqual([]);
  });

  test("aborted while the check runs, records nothing", async () => {
    const started = Promise.withResolvers<void>();
    const exec = () => {
      started.resolve();
      return new Promise<never>(() => {});
    };
    await using omh = await questing({ script: { exec } });
    const controller = new AbortController();
    const ensure = createEnsureReceipt(omh.ctx);
    const pending = ensure(
      await questOf(omh),
      await treeOf(omh.ctx.root),
      effectOf(omh, controller.signal)
    );
    await started.promise;
    controller.abort();
    expect(await pending).toEqual({ kind: "aborted" });
    expect((await questOf(omh)).receipts).toEqual([]);
    expect(await rowsOf(omh, "receipt")).toEqual([]);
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
    const [tree, state] = [await treeOf(omh.ctx.root), await questOf(omh)];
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
    const ensured = async () =>
      ensure(await questOf(omh), await treeOf(omh.ctx.root), effectOf(omh));
    expect(await ensured()).toEqual({ kind: "unverified", noCheck: "unnamed" });
    await keepCheck(omh.ctx.dir, null, 0);
    expect(await ensured()).toEqual({ kind: "unverified", noCheck: "none" });
    expect(callsTo(omh, "exec")).toEqual([]);
  });

  test("the user's kept answer is the check, in OMH's run and in the Conductor's, and each receipt says so", async () => {
    await using omh = await questing({
      options: {},
      script: { exec: () => ({ exitCode: 127, output: "tsc: not found\n" }) },
    });
    await keepCheck(omh.ctx.dir, CHECK, 0);
    const check = { command: CHECK, source: "kept" } as const;
    const ensure = createEnsureReceipt(omh.ctx);

    const failed = await ensure(await questOf(omh), await treeOf(omh.ctx.root), effectOf(omh));
    expect(failed).toMatchObject({ receipt: { command: CHECK, exit: 127, check } });
    const call = shell(omh, CHECK);
    await omh.driver.emitToolBefore(call);
    await omh.driver.emitToolAfter(call, { exitCode: 0, output: "", ms: 1 });

    expect((await questOf(omh)).receipts).toMatchObject([
      { by: "omh", exit: 127, check },
      { by: "agent", exit: 0, check },
    ]);
    expect(await readKept(omh.ctx.dir)).toBe(CHECK);
  });

  test("a run of another check speaks for no tree of this one, a pass or a red, and gives way to its run", async () => {
    await using omh = await questing({ options: {}, script: { exec: () => ({ exitCode: 1 }) } });
    const ensure = createEnsureReceipt(omh.ctx);
    const ensured = async () =>
      ensure(await questOf(omh), await treeOf(omh.ctx.root), effectOf(omh));
    const held = async () =>
      (await questOf(omh)).receipts.map(({ command, exit }) => [command, exit]);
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
      await questOf(omh),
      await treeOf(omh.ctx.root),
      effectOf(omh)
    );
    expect(ensured).toMatchObject({ ran: true, receipt: { by: "omh" } });
  });
});
