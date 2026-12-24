import { describe, expect, test } from "bun:test";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { QUEST_LIMITS, type Receipt } from "../graph/quest";
import { AGENT, type ToolCall } from "../host/types";
import { wire } from "../plugin";
import {
  callsTo,
  conductorIdle,
  effectOf,
  linkedWorktree,
  questOf,
  ran,
  rowsOf,
  type Started,
  shell,
  treeOf,
} from "../testing";
import { CHECK, OF_CHECK, questing } from "../testing/gate";
import { createEnsureReceipt } from "./own-run";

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
    const tree = await treeOf(omh.ctx.root);

    expect((await questOf(omh)).receipts).toEqual([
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
    expect(await rowsOf(omh, "receipt")).toEqual([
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
    const started = await treeOf(omh.ctx.root);
    await omh.driver.emitToolBefore(call);
    // A fixer, as pre-commit runs one: it rewrites a file, then fails.
    await writeFile(join(omh.repo.path, "a.ts"), "export const a = 1;\n");
    await omh.driver.emitToolAfter(call, { exitCode: 1, output: "files were modified\n", ms: 1 });
    const left = await treeOf(omh.ctx.root);

    expect((await questOf(omh)).receipts.map(({ exit, tree }) => [exit, tree])).toEqual([
      [1, started],
    ]);
    expect((await rowsOf(omh, "receipt")).map(({ exit, tree }) => [exit, tree])).toEqual([
      [1, started],
    ]);
    const ensure = createEnsureReceipt(omh.ctx);
    expect(await ensure(await questOf(omh), left, effectOf(omh))).toMatchObject({
      receipt: { exit: 0, tree: left, by: "omh" },
    });
    expect(callsTo(omh, "exec")).toHaveLength(1);
  });

  test("failing, names the tree it left when OMH did not see it start", async () => {
    await using omh = await questing();
    await writeFile(join(omh.repo.path, "a.ts"), "export const a = 1;\n");
    await omh.driver.emitToolAfter(shell(omh, CHECK), { exitCode: 1, output: "", ms: 1 });
    expect((await questOf(omh)).receipts.map(({ tree }) => tree)).toEqual([
      await treeOf(omh.ctx.root),
    ]);
  });

  test("keeps the end of the output, cut between characters", async () => {
    await using omh = await questing();
    const output = `${"🧪".repeat(QUEST_LIMITS.tailChars)}done`;
    await ran(omh, shell(omh, CHECK), { exitCode: 1, output });
    const [receipt] = (await questOf(omh)).receipts;
    expect([...(receipt?.tail ?? "")]).toHaveLength(QUEST_LIMITS.tailChars);
    expect(receipt?.tail.endsWith("🧪done")).toBe(true);
  });

  test("records nothing when run elsewhere, in another worktree, or by another agent", async () => {
    await using omh = await questing();
    await mkdir(join(omh.repo.path, "sub"));
    await omh.repo.git("commit", "--allow-empty", "-qm", "init");
    await using worktree = await linkedWorktree(omh.repo);
    const elsewhere = [
      shell(omh, CHECK, { cwd: join(omh.repo.path, "sub") }),
      shell(omh, CHECK, { cwd: worktree.path }),
      shell(omh, CHECK, { agent: AGENT.explore }),
      shell(omh, CHECK, { agent: AGENT.plan }),
      shell(omh, CHECK, { agent: "build" }),
      shell(omh, CHECK, { session: { id: "h1", parentID: "s1" } }),
    ];
    for (const call of elsewhere) await ran(omh, call);
    expect((await questOf(omh)).receipts).toEqual([]);
    expect(await rowsOf(omh, "receipt")).toEqual([]);
  });

  test("delivered twice, records one receipt", async () => {
    await using omh = await questing();
    const call = shell(omh, CHECK);
    await ran(omh, call);
    await omh.driver.emitToolAfter(call, { exitCode: 0, output: "", ms: 1_000 });
    expect((await questOf(omh)).receipts).toHaveLength(1);
    expect(await rowsOf(omh, "receipt")).toHaveLength(1);
  });

  test("past the cap drops the oldest receipt, and the state saves", async () => {
    await using omh = await questing();
    await ran(omh, shell(omh, CHECK));
    const [first] = (await questOf(omh)).receipts;
    const ids = Array.from({ length: QUEST_LIMITS.receipts }, (_, i) => `call-${i}`);
    const full = ids.map((callId) => ({ ...(first as Receipt), callId }));
    await omh.ctx.runner.update("s1", (state) => ({ ...state, receipts: full }));

    const last = shell(omh, CHECK);
    await ran(omh, last);

    const kept = (await questOf(omh)).receipts.map((receipt) => receipt.callId);
    expect(kept).toEqual([...ids.slice(1), last.id]);
  });

  test("piped under pipefail, records the check's own exit code", async () => {
    await using omh = await questing();
    await ran(omh, shell(omh, `${CHECK} 2>&1 | tail -40`), { exitCode: 3, output: "3 fail\n" });
    expect((await questOf(omh)).receipts.map((receipt) => receipt.exit)).toEqual([3]);
    expect((await rowsOf(omh, "receipt")).map((row) => row.counted)).toEqual([true]);
  });

  test("at the end of a line that edits first, passing, records the check alone on the tree the line left", async () => {
    await using omh = await questing();
    const command = `sed -i s/a/b/ a.ts\n${CHECK} 2>&1 | grep -E "pass|fail" | head -20`;
    const call = shell(omh, command);
    await omh.driver.emitToolBefore(call);
    await writeFile(join(omh.repo.path, "a.ts"), "export const b = 1;\n");
    await omh.driver.emitToolAfter(call, { exitCode: 0, output: "120 pass\n", ms: 1_000 });
    const tree = await treeOf(omh.ctx.root);

    expect((await questOf(omh)).receipts).toMatchObject([{ command: CHECK, exit: 0, tree }]);
    expect(await rowsOf(omh, "receipt")).toMatchObject([{ command, exit: 0, tree, counted: true }]);
  });

  test.each(["; ", " && ", "\n"])(
    "with a git command after it and %j between, passing, is a receipt, so the next stop runs nothing",
    async (separator) => {
      await using omh = await questing({ parts: wire });
      const command = `${CHECK} 2>&1 | tail -8${separator}git status --short`;
      await writeFile(join(omh.repo.path, "a.ts"), "export const a = 1;\n");
      await ran(omh, shell(omh, command));
      await omh.driver.emitIdle(conductorIdle());

      const tree = await treeOf(omh.ctx.root);
      expect(await questOf(omh)).toMatchObject({
        node: "ready",
        receipts: [{ command: CHECK, exit: 0, tree, by: "agent" }],
      });
      expect(callsTo(omh, "exec")).toEqual([]);
      expect(await rowsOf(omh, "receipt")).toMatchObject([{ command, tree, counted: true }]);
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
    expect((await questOf(omh)).receipts).toMatchObject([{ command: CHECK, exit: 0, tree }]);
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
    expect((await questOf(omh)).receipts).toEqual([]);
    expect(await rowsOf(omh, "receipt")).toMatchObject([
      {
        command: COMMITTING,
        exit: 0,
        tree: await treeOf(omh.ctx.root),
        counted: false,
        reason: "form",
      },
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

    expect((await questOf(omh)).receipts).toEqual([]);
    expect(await rowsOf(omh, "receipt")).toMatchObject([
      { exit: 0, counted: false, reason: "form" },
    ]);
  });

  test.each([0, 3])(
    "after the agent's own pipefail, records the check's exit code, %d, and the check alone",
    async (exitCode) => {
      await using omh = await questing();
      const command = `set -o pipefail; ${CHECK} 2>&1 | tail -n 40`;
      await ran(omh, shell(omh, command), { exitCode });
      expect((await questOf(omh)).receipts).toMatchObject([{ command: CHECK, exit: exitCode }]);
      expect(await rowsOf(omh, "receipt")).toMatchObject([
        { command, exit: exitCode, counted: true },
      ]);
    }
  );

  test("is a receipt when AGENTS.md has a comment after the check, so the next stop runs nothing", async () => {
    await using omh = await questing({ options: {}, parts: wire });
    const agents = "## Checks\n\n```sh\nbun run check   # what CI runs\n```\n";
    await writeFile(join(omh.repo.path, "AGENTS.md"), agents);
    await ran(omh, shell(omh, CHECK));
    await omh.driver.emitIdle(conductorIdle());

    expect(await questOf(omh)).toMatchObject({
      node: "ready",
      receipts: [{ command: CHECK, exit: 0, tree: await treeOf(omh.ctx.root), by: "agent" }],
    });
    expect(callsTo(omh, "exec")).toEqual([]);
  });
});

describe("a run of the check beside other work", () => {
  const edit = (omh: Started, text: string) => writeFile(join(omh.repo.path, "a.ts"), text);
  const EXITED = { exitCode: 0, output: "", ms: 1 };

  /** The Conductor's run of the check in step `m1`, which exits `exitCode` once `during` is over. */
  async function checked(omh: Started, during: () => Promise<void>, exitCode = 0): Promise<void> {
    const run = shell(omh, CHECK, { step: "m1" });
    await omh.driver.emitToolBefore(run);
    await during();
    await omh.driver.emitToolAfter(run, { ...EXITED, exitCode });
  }

  const others: [string, Partial<ToolCall>][] = [
    ["another call of its step", { step: "m1", kind: "edit", paths: ["a.ts"], tool: "edit" }],
    ["a subagent", { session: { id: "h1", parentID: "s1" }, agent: "build" }],
    ["another session in the folder", { session: { id: "s2" } }],
  ];
  test.each(others)(
    "is no receipt when %s changes a file meanwhile, and OMH then runs the check on what is there",
    async (_, overrides) => {
      const exec = () => ({ exitCode: 1, output: "1 fail\n" });
      await using omh = await questing({ script: { exec } });
      await checked(omh, async () => {
        const other = shell(omh, "echo broken > a.ts", overrides);
        await omh.driver.emitToolBefore(other);
        await edit(omh, "broken\n");
        await omh.driver.emitToolAfter(other, EXITED);
      });
      const tree = await treeOf(omh.ctx.root);

      expect((await questOf(omh)).receipts).toEqual([]);
      expect(await rowsOf(omh, "receipt")).toMatchObject([
        { command: CHECK, exit: 0, tree, by: "agent", counted: false, reason: "moved" },
      ]);
      const ensure = createEnsureReceipt(omh.ctx);
      expect(await ensure(await questOf(omh), tree, effectOf(omh))).toMatchObject({
        ran: true,
        receipt: { exit: 1, tree },
      });
    }
  );

  test("is no receipt while a shell in the background changes files, and one again after a stop that lists none", async () => {
    await using omh = await questing();
    await ran(omh, shell(omh, "npm run codegen"), { exitCode: null });
    await checked(omh, () => edit(omh, "generated\n"));
    await omh.driver.emitIdle(
      conductorIdle({ background: { reports: 0, shells: ["npm run codegen"] } })
    );
    await checked(omh, () => edit(omh, "generated again\n"));
    expect((await questOf(omh)).receipts).toEqual([]);

    await omh.driver.emitIdle(conductorIdle());
    // The check's own fix now.
    await checked(omh, () => edit(omh, "formatted\n"));

    const counted = (await rowsOf(omh, "receipt")).map((row) => row.counted);
    expect(counted).toEqual([false, false, true]);
    expect((await questOf(omh)).receipts).toMatchObject([
      { exit: 0, tree: await treeOf(omh.ctx.root) },
    ]);
  });

  test("is a receipt when that changes nothing, so the next stop runs nothing", async () => {
    await using omh = await questing({ parts: wire });
    await edit(omh, "export const a = 1;\n");
    await checked(omh, async () => {
      await ran(omh, shell(omh, "ls", { step: "m1" }));
    });
    await omh.driver.emitIdle(conductorIdle());

    expect(await questOf(omh)).toMatchObject({ node: "ready", receipts: [{ exit: 0 }] });
    expect(callsTo(omh, "exec")).toEqual([]);
  });

  test("is a receipt for the files it fixed itself, from a script and beside a Scout's start", async () => {
    await using omh = await questing();
    const delegates = ["execute", "subagent"].map((tool) =>
      shell(omh, "", { kind: "delegate", tool, step: "m1" })
    );
    for (const call of delegates) await omh.driver.emitToolBefore(call);
    await checked(omh, () => edit(omh, "formatted\n"));

    expect((await questOf(omh)).receipts).toMatchObject([
      { exit: 0, tree: await treeOf(omh.ctx.root) },
    ]);
  });

  test("is a receipt for the files it fixed once a subagent's run has ended on a call that the user refused", async () => {
    await using omh = await questing();
    const session = { id: "h1", parentID: "s1" };
    await omh.driver.emitToolBefore(shell(omh, "rm a.ts", { session, agent: "build" }));
    await omh.driver.emitRunEnd(session.id);
    await checked(omh, () => edit(omh, "formatted\n"));

    expect((await questOf(omh)).receipts).toMatchObject([
      { exit: 0, tree: await treeOf(omh.ctx.root) },
    ]);
  });

  test("is no receipt when OMH did not see it start, as it can't tell what was beside it", async () => {
    await using omh = await questing();
    await omh.driver.emitToolAfter(shell(omh, CHECK), EXITED);

    expect((await questOf(omh)).receipts).toEqual([]);
    expect(await rowsOf(omh, "receipt")).toMatchObject([{ counted: false, reason: "moved" }]);
  });

  test("that fails names the tree it started on, whatever changed meanwhile", async () => {
    await using omh = await questing();
    const started = await treeOf(omh.ctx.root);
    await checked(
      omh,
      async () => {
        await ran(omh, shell(omh, "echo x > a.ts", { step: "m1" }));
        await edit(omh, "x\n");
      },
      1
    );

    expect((await questOf(omh)).receipts).toMatchObject([{ exit: 1, tree: started }]);
  });

  test("is no receipt when git could not hash the tree it started on, as it may have changed", async () => {
    await using omh = await questing();
    const [git, away] = [join(omh.repo.path, ".git"), join(omh.repo.path, ".git-away")];
    const run = shell(omh, CHECK, { step: "m1" });
    await rename(git, away);
    await omh.driver.emitToolBefore(run);
    await rename(away, git);
    await ran(omh, shell(omh, "echo x > a.ts", { step: "m1" }));
    await omh.driver.emitToolAfter(run, EXITED);

    expect(await rowsOf(omh, "receipt")).toMatchObject([{ counted: false, reason: "moved" }]);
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
      const tree = await treeOf(omh.ctx.root);

      expect((await questOf(omh)).receipts).toEqual([]);
      expect(await rowsOf(omh, "receipt")).toEqual([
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
      await ensure(await questOf(omh), tree, effect);
      await ensure(await questOf(omh), tree, effect);
      expect(callsTo(omh, "exec")).toHaveLength(1);
    }
  );

  test("with no exit code, writes a no-exit row, and ensureReceipt then runs the check once", async () => {
    await using omh = await questing({ script: { exec: () => ({ exitCode: 0, output: "ok" }) } });
    await ran(omh, shell(omh, CHECK), { exitCode: null, output: "", ms: null });
    const tree = await treeOf(omh.ctx.root);

    expect((await questOf(omh)).receipts).toEqual([]);
    expect(await rowsOf(omh, "receipt")).toEqual([
      expect.objectContaining({ exit: null, tree, ms: 0, counted: false, reason: "no-exit" }),
    ]);
    const ensure = createEnsureReceipt(omh.ctx);
    await ensure(await questOf(omh), tree, effectOf(omh));
    await ensure(await questOf(omh), tree, effectOf(omh));
    expect(callsTo(omh, "exec")).toHaveLength(1);
  });

  test.each([`${CHECK} | grep FAIL`, `${CHECK} | tail -8; git status --short`])(
    "%j that fails writes a form row, since another command may have failed",
    async (command) => {
      await using omh = await questing();
      await ran(omh, shell(omh, command), { exitCode: 1 });
      const tree = await treeOf(omh.ctx.root);

      expect((await questOf(omh)).receipts).toEqual([]);
      expect(await rowsOf(omh, "receipt")).toMatchObject([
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
    const tree = await treeOf(omh.ctx.root);

    expect((await questOf(omh)).receipts).toEqual([]);
    expect(await rowsOf(omh, "receipt")).toEqual(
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

    expect(await rowsOf(omh, "receipt")).toMatchObject([
      { command: `${check}; echo done`, counted: false, reason: "form" },
    ]);
  });
});
