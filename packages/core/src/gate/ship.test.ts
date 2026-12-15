import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { treeHash } from "../git";
import type { Receipt } from "../graph/quest";
import { AGENT, type Answer } from "../host/types";
import {
  type FakeToolResult,
  questState,
  ran,
  type Started,
  type StartOptions,
  shell,
  startOnFake,
  tempDir,
  userPrompt,
} from "../testing";
import type { TraceRow } from "../trace";
import { receipts } from "./receipts";
import { type Push, shipCheck, shipGuard } from "./ship";

const CHECK = "bun run check";

const HEAD = "1a2b3c4d5e";
const WORK = "9f8e7d6c5b";

const receipt = (tree: string, exit: number | null, tail = ""): Receipt => ({
  command: CHECK,
  exit,
  tree,
  tail,
  ms: 1,
  at: 0,
  by: "agent",
});

const push = (overrides: Partial<Push> = {}): Push => ({
  dir: "/repo",
  movesHead: false,
  check: CHECK,
  headTree: HEAD,
  workTree: HEAD,
  leftOut: undefined,
  told: false,
  root: "/repo",
  inRoot: true,
  ...overrides,
});

/** The verdict in a quest that holds `held`. */
const judge = (held: Receipt[], overrides?: Partial<Push>) =>
  shipCheck(questState({ receipts: held }), push(overrides));

describe("shipCheck", () => {
  test("a passing check on the commit's tree lets the push run, whatever else the tree saw", () => {
    const ok = { kind: "ok" } as const;
    expect(judge([receipt(HEAD, 0)])).toEqual(ok);
    expect(judge([receipt(HEAD, 1), receipt(HEAD, 0)])).toEqual(ok);
    expect(judge([receipt(HEAD, 0), receipt(HEAD, 1)])).toEqual(ok);
    expect(judge([receipt(HEAD, 0)], { workTree: WORK })).toEqual(ok);
    expect(judge([receipt(HEAD, 0)], { workTree: undefined })).toEqual(ok);
    expect(judge([receipt(HEAD, 0)], { inRoot: false, dir: "/other" })).toEqual(ok);
  });

  test("a commit this quest already pushed may go out again, as a PR, unless the line makes another", () => {
    const shipped = questState({ receipts: [receipt(HEAD, 1)], shippedTree: HEAD });
    expect(shipCheck(shipped, push())).toEqual({ kind: "ok" });
    expect(shipCheck(shipped, push({ check: undefined }))).toEqual({ kind: "ok" });
    expect(shipCheck(shipped, push({ movesHead: true })).kind).toBe("refuse");
    const another = { headTree: WORK, workTree: WORK };
    expect(shipCheck(shipped, push(another)).kind).toBe("refuse");
  });

  test("with no check, asks", () => {
    expect(judge([], { check: undefined })).toMatchInlineSnapshot(`
      {
        "kind": "ask",
        "question": "No project check found (set \`check\`, or add a Checks section to AGENTS.md). Push unverified?",
        "rule": "no-check",
      }
    `);
  });

  test("with no quest, asks, since no run of the check was recorded", () => {
    expect(shipCheck(undefined, push())).toMatchInlineSnapshot(`
      {
        "kind": "ask",
        "question": "OMH has no quest in this session, so it recorded no check run. Push unverified?",
        "rule": undefined,
      }
    `);
    expect(shipCheck(undefined, push({ movesHead: true }))).toEqual(shipCheck(undefined, push()));
  });

  test("after a command that can move HEAD, refuses, even with a pass on the old commit", () => {
    expect(judge([receipt(HEAD, 0)], { movesHead: true })).toMatchInlineSnapshot(`
      {
        "kind": "refuse",
        "reason": "OMH checks the commit you push before your command runs. Commit first, then push in a separate command.",
        "rule": "commit-first",
      }
    `);
  });

  describe("with a pass on the working tree only", () => {
    const passed = [receipt(WORK, 0)];
    const leaves = (quest: string[], earlier: string[]) => ({
      workTree: WORK,
      leftOut: { quest, earlier },
    });

    test("refuses when the commit leaves out a change of the quest's, and names only those", () => {
      const refused = judge(passed, leaves(["src/b.ts", "src/b.test.ts"], ["notes.md"]));
      expect(refused).toMatchInlineSnapshot(`
        {
          "kind": "refuse",
          "reason": "OMH: the check passed on your working tree, but the commit you're pushing leaves out src/b.ts, src/b.test.ts. Commit what this change needs, delete only files you made, then push. If one is not part of this change, leave it and push again: OMH then asks the user.",
          "rule": "uncommitted",
        }
      `);
      expect(judge([receipt(HEAD, 1), ...passed], leaves(["src/b.ts"], []))).toMatchObject({
        kind: "refuse",
        rule: "uncommitted",
      });
    });

    test("asks when it leaves out only what was there before the quest", () => {
      expect(judge(passed, leaves([], ["notes.md", "config.json"]))).toMatchInlineSnapshot(`
        {
          "kind": "ask",
          "question": "The check passed with changes that this commit leaves out and that were there before this quest: notes.md, config.json. Push anyway?",
          "rule": "uncommitted",
        }
      `);
    });

    test("asks about a commit it has refused over those files, and names them all", () => {
      const told = { ...leaves(["src/b.ts"], ["notes.md"]), told: true };
      expect(judge(passed, told)).toMatchInlineSnapshot(`
        {
          "kind": "ask",
          "question": "The check passed with changes that this commit leaves out: src/b.ts, notes.md. Push anyway?",
          "rule": "uncommitted",
        }
      `);
      expect(judge([receipt(WORK, 1, "2 fail")], told)).toMatchInlineSnapshot(`
        {
          "kind": "ask",
          "question": "The check fails on your working tree: 2 fail. It has changes that this commit leaves out: src/b.ts, notes.md. Push anyway?",
          "rule": "red",
        }
      `);
      // A run is still the Conductor's to make: it tells the user what they are asked about.
      expect(judge([], told)).toEqual(judge([]));
    });

    test("asks, with no paths, when git could not say what it leaves out", () => {
      expect(judge(passed, { workTree: WORK, leftOut: undefined })).toMatchInlineSnapshot(`
        {
          "kind": "ask",
          "question": "The check passed on your working tree, but it differs from the commit you're pushing. Push anyway?",
          "rule": "uncommitted",
        }
      `);
    });

    test("cuts a long list of paths to 200 characters", () => {
      const many = Array.from({ length: 50 }, (_, i) => `src/file-${i}.ts`);
      const listed = `${many.join(", ").slice(0, 199)}…`;
      const refused = judge(passed, leaves(many, []));
      const asks = judge(passed, leaves([], many));
      expect(refused.kind === "refuse" && refused.reason).toContain(`leaves out ${listed}. Commit`);
      expect(asks.kind === "ask" && asks.question).toContain(`before this quest: ${listed}. Push`);
    });

    test("asks about the commit's own failed run first, which a question about files would hide", () => {
      const failed = receipt(HEAD, 1, "2 fail");
      const red = judge([failed]);
      expect(judge([failed, ...passed], leaves([], ["config.json"]))).toEqual(red);
      expect(judge([failed, ...passed], { workTree: WORK, leftOut: undefined })).toEqual(red);
    });
  });

  describe("with a failed run on the working tree only", () => {
    const failed = [receipt(WORK, 1, "1 pass\n2 fail\n")];

    test("asks when the commit leaves out only what was there before the quest", () => {
      const leftOut = { quest: [], earlier: ["notes.md"] };
      expect(judge(failed, { workTree: WORK, leftOut })).toMatchInlineSnapshot(`
        {
          "kind": "ask",
          "question": "The check fails on your working tree: 2 fail. It has changes that this commit leaves out and that were there before this quest: notes.md. Push anyway?",
          "rule": "red",
        }
      `);
      expect(judge(failed, { workTree: WORK, leftOut: undefined })).toMatchInlineSnapshot(`
        {
          "kind": "ask",
          "question": "The check fails on your working tree: 2 fail. It differs from the commit you're pushing. Push anyway?",
          "rule": "red",
        }
      `);
    });

    test("refuses while a change of the quest's is left out, which another run would not settle", () => {
      const leftOut = { quest: ["b.ts"], earlier: ["notes.md"] };
      expect(judge(failed, { workTree: WORK, leftOut })).toMatchInlineSnapshot(`
        {
          "kind": "refuse",
          "reason": "OMH: the commit you're pushing (tree \`1a2b3c4\`) has no passing check and leaves out b.ts. Commit what this change needs, delete only files you made, run \`bun run check\`, then push in a separate command. If one is not part of this change, leave it and push again: OMH then asks the user.",
          "rule": "uncommitted",
        }
      `);
    });
  });

  test("with no run anywhere, refuses over a change of the quest's before asking for one", () => {
    const leftOut = { quest: ["b.ts"], earlier: ["notes.md"] };
    const refused = judge([], { workTree: WORK, leftOut });
    expect(refused).toEqual(judge([receipt(WORK, 1)], { workTree: WORK, leftOut }));
    expect(judge([], { workTree: WORK, leftOut: { ...leftOut, quest: [] } })).toEqual(judge([]));
  });

  test("a commit that failed on its own is asked about, unless the work tree passed", () => {
    const leftOut = { quest: ["fix.ts"], earlier: [] };
    const failed = receipt(HEAD, 1, "2 fail");
    const red = judge([failed]);
    expect(judge([failed], { workTree: WORK, leftOut })).toEqual(red);
    expect(judge([failed, receipt(WORK, 1)], { workTree: WORK, leftOut })).toEqual(red);
    expect(judge([failed, receipt(WORK, 0)], { workTree: WORK, leftOut })).toMatchObject({
      kind: "refuse",
      rule: "uncommitted",
    });
  });

  test("on a commit whose check failed, asks with the output's last line", () => {
    expect(judge([receipt(HEAD, 1, "1 pass\n 2 fail\n\n")])).toMatchInlineSnapshot(`
      {
        "kind": "ask",
        "question": "The check fails on the commit you're pushing (tree \`1a2b3c4\`): 2 fail. Push anyway?",
        "rule": "red",
      }
    `);
    expect(judge([receipt(HEAD, null)])).toMatchInlineSnapshot(`
      {
        "kind": "ask",
        "question": "The check fails on the commit you're pushing (tree \`1a2b3c4\`): no output. Push anyway?",
        "rule": "red",
      }
    `);
    const long = judge([receipt(HEAD, 1, "x".repeat(300))]);
    expect(long.kind === "ask" && long.question).toContain(`: ${"x".repeat(199)}….`);
  });

  test("with no run on the commit, refuses and names the check", () => {
    expect(judge([receipt(WORK, 1)], { workTree: undefined })).toMatchInlineSnapshot(`
      {
        "kind": "refuse",
        "reason": "OMH: the commit you're pushing (tree \`1a2b3c4\`) has no passing check. Run \`bun run check\` on it, then push in a separate command.",
        "rule": "no-receipt",
      }
    `);
  });

  test("outside the work tree OMH records, asks, since no run there would give a receipt", () => {
    const outside = { inRoot: false, dir: "/other" };
    const asks = judge([], outside);
    expect(asks).toMatchInlineSnapshot(`
      {
        "kind": "ask",
        "question": "OMH records check runs only in \`/repo\`, where OpenCode was opened, so it has none for the commit you're pushing from \`/other\`. Push unverified?",
        "rule": "elsewhere",
      }
    `);
    expect(judge([receipt(HEAD, 0)], { ...outside, movesHead: true })).toEqual(asks);
    // A tree checked at the root speaks for the same tree anywhere.
    expect(judge([receipt(HEAD, 1, "2 fail")], outside)).toEqual(
      judge([receipt(HEAD, 1, "2 fail")])
    );
  });

  test("before the first commit there is nothing to push, unless the same line makes it", () => {
    expect(judge([], { headTree: undefined })).toEqual({ kind: "ok" });
    expect(judge([], { headTree: undefined, movesHead: true })).toEqual(
      judge([], { movesHead: true })
    );
  });
});

/**
 * OMH with the receipts and the ship guard, one commit, and a quest started in `s1`, on a work tree
 * that also holds `uncommitted`.
 */
async function questing(
  options: StartOptions = {},
  uncommitted: Record<string, string> = {}
): Promise<Started> {
  const modules = [receipts, shipGuard];
  const omh = await startOnFake({ modules, options: { check: CHECK }, ...options });
  await commit(omh, "a.ts");
  for (const [file, text] of Object.entries(uncommitted)) {
    await writeFile(join(omh.repo.path, file), text);
  }
  await omh.driver.emitUserPrompt(userPrompt("Push the branch"));
  return omh;
}

/** Writes `file` and commits the whole work tree. */
async function commit(omh: Started, file: string): Promise<void> {
  await writeFile(join(omh.repo.path, file), `// ${randomUUID()}\n`);
  await omh.repo.git("add", "-A");
  await omh.repo.git("commit", "-qm", file);
}

const headOf = async (omh: Started) => (await omh.repo.git("rev-parse", "HEAD^{tree}")).trim();

type ShipRow = Extract<TraceRow, { kind: "ship" }>;

const shipRows = async (omh: Started) =>
  (await omh.rows()).filter((row): row is ShipRow => row.kind === "ship");

const rules = async (omh: Started) => (await shipRows(omh)).map((row) => row.rule);
const verdicts = async (omh: Started) => (await shipRows(omh)).map((row) => row.verdict);
const asked = (omh: Started) => omh.driver.calls.filter((call) => call.method === "ask");
const openQuestion = (omh: Started) => omh.ctx.host.hasOpenQuestion({ id: "s1" });
const answers = (answer: Answer): StartOptions => ({ script: { ask: () => answer } });
const allowed = { kind: "allowed" } as const;

describe("a push by the Conductor", () => {
  test("with no edit and no run on the commit is refused, until its own run of the check passes", async () => {
    await using omh = await questing({ now: () => 7_000 });
    const tree = await headOf(omh);

    const reason = expect.stringContaining(`(tree \`${tree.slice(0, 7)}\`) has no passing check`);

    expect(await ran(omh, shell(omh, "git push"))).toEqual({ kind: "refused", reason });
    await ran(omh, shell(omh, CHECK));
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);

    const push = { v: 1, kind: "ship", ts: 7_000, session: "s1", quest: 1 } as const;
    expect(await shipRows(omh)).toEqual([
      { ...push, command: "git push", tree, verdict: "refused", rule: "no-receipt", reason },
      { ...push, command: "git push", tree, verdict: "ok" },
    ]);
  });

  test("is judged on the commit, not on the working tree the check passed on", async () => {
    await using omh = await questing();
    await writeFile(join(omh.repo.path, "a.ts"), "export const fixed = true;\n");
    await ran(omh, shell(omh, CHECK));

    expect(await ran(omh, shell(omh, "git push"))).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("the commit you're pushing leaves out a.ts."),
    });
    expect(await rules(omh)).toEqual(["uncommitted"]);
    await omh.repo.git("commit", "-qam", "fix");
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
  });

  test("chained after a commit or a pull is refused, though the old commit passed", async () => {
    await using omh = await questing();
    await ran(omh, shell(omh, CHECK));

    for (const line of ["git commit -am x && git push", "git pull --rebase && git push"]) {
      expect(await ran(omh, shell(omh, line))).toMatchObject({
        kind: "refused",
        reason: expect.stringContaining("Commit first, then push in a separate command."),
      });
    }
    expect(await rules(omh)).toEqual(["commit-first", "commit-first"]);
    expect(await ran(omh, shell(omh, "git push && git status"))).toEqual(allowed);
  });

  test("from another worktree is judged on that worktree's commit, however the line gets there", async () => {
    await using omh = await questing(answers({ kind: "option", id: "cancel" }));
    await ran(omh, shell(omh, CHECK));
    const other = join(await realpath(join(omh.repo.path, "..")), `wt-${randomUUID()}`);
    await omh.repo.git("worktree", "add", "-q", other);
    await writeFile(join(other, "b.ts"), "export const b = 1;\n");
    await omh.repo.git("-C", other, "add", "-A");
    await omh.repo.git("-C", other, "commit", "-qm", "b");
    const pushes = [
      shell(omh, "git push", { cwd: other }),
      shell(omh, `cd ${other} && git push`),
      shell(omh, `git -C ${other} push`),
    ];
    try {
      for (const call of pushes) {
        expect(await ran(omh, call)).toMatchObject({
          kind: "refused",
          reason: expect.stringContaining(`the commit you're pushing from \`${other}\``),
        });
      }
      expect(asked(omh)).toHaveLength(pushes.length);
      expect(await rules(omh)).toEqual(pushes.map(() => "elsewhere"));
    } finally {
      await omh.repo.git("worktree", "remove", "--force", other);
    }
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
  });

  test("that git cannot read the commit of is refused with git's reason", async () => {
    await using omh = await questing();
    await using outside = await tempDir();
    const said = async (line: string) => {
      const outcome = await ran(omh, shell(omh, line));
      const reason = outcome.kind === "refused" ? outcome.reason : "";
      return reason.replace(outside.path, "<outside>").replace(omh.repo.path, "<repo>");
    };

    expect(await said(`cd ${outside.path} && git push`)).toMatchInlineSnapshot(
      `"OMH: git could not read the commit you're pushing in \`<outside>\`: fatal: not a git repository (or any of the parent directories): .git. Fix that, or name the directory in full, then push."`
    );
    expect(await said('cd "$WORKTREE" && git push')).toContain("<repo>/$WORKTREE");
    const unreadable = { verdict: "refused", rule: "unreadable" };
    expect(await shipRows(omh)).toMatchObject([unreadable, unreadable]);
    expect((await shipRows(omh)).map((row) => row.tree)).toEqual([undefined, undefined]);
  });

  test("runs on a passing commit when the working tree cannot be hashed", async () => {
    await using omh = await questing();
    await ran(omh, shell(omh, CHECK));
    await writeFile(join(omh.repo.path, ".git", "index"), "not an index");

    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
  });

  test("before the first commit runs, and writes a row with no tree", async () => {
    await using omh = await startOnFake({ modules: [shipGuard], options: { check: CHECK } });
    await omh.driver.emitUserPrompt(userPrompt("Push it"));

    expect(await ran(omh, shell(omh, "git push"), { exitCode: 1 })).toEqual(allowed);
    const [row] = await shipRows(omh);
    expect(row?.verdict).toBe("ok");
    expect(row).not.toHaveProperty("tree");
  });

  test("is refused when the guard itself fails", async () => {
    const broken = () => {
      throw new Error("the host opened no form");
    };
    await using omh = await questing({ options: {}, script: { ask: broken } });
    expect(await ran(omh, shell(omh, "git push"))).toMatchInlineSnapshot(`
      {
        "kind": "refused",
        "reason": "OMH could not judge this push: the host opened no form. Ask the user to push it.",
      }
    `);
  });

  test("by any other agent is not checked", async () => {
    await using omh = await questing();
    for (const agent of [AGENT.explore, AGENT.plan, "build"]) {
      expect(await ran(omh, shell(omh, "git push", { agent }))).toEqual(allowed);
    }
    expect(await shipRows(omh)).toEqual([]);
    expect((await omh.ctx.runner.read("s1"))?.shippedTree).toBeUndefined();
  });
});

describe("a push beside files that were uncommitted before the quest", () => {
  const yes = answers({ kind: "option", id: "push" });
  const no = answers({ kind: "option", id: "cancel" });
  const question = (files: string) =>
    `The check passed with changes that this commit leaves out and that were there before this quest: ${files}. Push anyway?`;

  /** The Conductor writes `files`, runs the check and commits only `added`. */
  async function work(
    omh: Started,
    files: string[],
    added = files,
    result: Partial<FakeToolResult> = {}
  ): Promise<void> {
    for (const file of files) await writeFile(join(omh.repo.path, file), "export {};\n");
    await ran(omh, shell(omh, CHECK), result);
    await omh.repo.git("add", ...added);
    await omh.repo.git("commit", "-qm", "work");
  }

  // `a.ts` is tracked, and `notes.md` is not.
  test.each(["notes.md", "a.ts"])("asks the user, and names %s", async (file) => {
    await using omh = await questing(yes, { [file]: "mine\n" });
    await work(omh, ["b.ts"]);

    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    expect(asked(omh).map((call) => call.args[1])).toMatchObject([{ text: question(file) }]);
    const reason = question(file);
    expect(await shipRows(omh)).toMatchObject([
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

      They said no. Settle it with them before you push again."
      ,
      }
    `);
    expect(await shipRows(omh)).toMatchObject([{ verdict: "declined", rule: "uncommitted" }]);
  });

  test("is refused, with no question, while a file the quest made is left out too", async () => {
    await using omh = await questing(yes, { "notes.md": "mine\n" });
    await work(omh, ["b.ts", "c.ts"], ["b.ts"]);

    expect(await ran(omh, shell(omh, "git push"))).toEqual({
      kind: "refused",
      reason:
        "OMH: the check passed on your working tree, but the commit you're pushing leaves out c.ts. " +
        "Commit what this change needs, delete only files you made, then push. If one is not part of " +
        "this change, leave it and push again: OMH then asks the user.",
    });
    expect(asked(omh)).toEqual([]);

    await omh.repo.git("add", "c.ts");
    await omh.repo.git("commit", "-qm", "the rest");
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    expect(asked(omh).map((call) => call.args[1])).toMatchObject([{ text: question("notes.md") }]);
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
    expect(asked(omh)).toEqual([]);
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    const text =
      "The check passed with changes that this commit leaves out: notes.md. Push anyway?";
    expect(asked(omh).map((call) => call.args[1])).toMatchObject([{ text }]);
    expect(await rules(omh)).toEqual(["uncommitted", "uncommitted"]);

    await work(omh, ["c.ts"]);
    expect(await ran(omh, shell(omh, "git push"))).toMatchObject({ kind: "refused" });
  });

  test("is asked about when each run of the check writes a file that git does not ignore", async () => {
    await using omh = await questing(yes);
    const report = join(omh.repo.path, "coverage.xml");
    const check = async (text: string) => {
      const call = shell(omh, CHECK);
      await omh.driver.emitToolBefore(call);
      await writeFile(report, text);
      await omh.driver.emitToolAfter(call, { exitCode: 0, output: "ok\n", ms: 1 });
    };
    await commit(omh, "b.ts");

    await check("run 1\n");
    await ran(omh, shell(omh, "git push"));
    await rm(report);
    await ran(omh, shell(omh, "git push"));
    await check("run 2\n");
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    expect(await rules(omh)).toEqual(["uncommitted", "no-receipt", "uncommitted"]);
    expect(await verdicts(omh)).toEqual(["refused", "refused", "confirmed"]);
  });

  test("asks when the check fails there, where no run could give the commit a receipt", async () => {
    await using omh = await questing(yes, { "notes.md": "mine\n" });
    await work(omh, ["b.ts"], ["b.ts"], { exitCode: 1, output: "2 fail\n" });

    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    expect(asked(omh)).toHaveLength(1);
    expect(await shipRows(omh)).toMatchObject([{ verdict: "confirmed", rule: "red" }]);
  });

  test("is refused over the quest's own file when the check fails there, and then asks", async () => {
    await using omh = await questing(yes, { "notes.md": "mine\n" });
    const red = { exitCode: 1, output: "2 fail\n" };
    await work(omh, ["b.ts", "c.ts"], ["b.ts"], red);

    expect(await ran(omh, shell(omh, "git push"))).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("has no passing check and leaves out c.ts. Commit what"),
    });
    await omh.repo.git("add", "c.ts");
    await omh.repo.git("commit", "-qm", "the rest");
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    expect(await rules(omh)).toEqual(["uncommitted", "red"]);
  });

  test("asks with no paths when git has lost the tree the quest started on", async () => {
    await using omh = await questing(yes, { "notes.md": "mine\n" });
    await work(omh, ["b.ts"]);
    const start = (await omh.ctx.runner.read("s1"))?.startTree ?? "";
    await rm(join(omh.repo.path, ".git", "objects", start.slice(0, 2), start.slice(2)));

    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    expect(asked(omh).map((call) => call.args[1])).toMatchObject([
      { text: expect.stringMatching(/^The check passed on your working tree, but it differs/) },
    ]);
  });

  test("asks nothing once the commit's own tree has passed", async () => {
    await using omh = await questing(no);
    await work(omh, ["b.ts"]);
    await writeFile(join(omh.repo.path, "notes.md"), "mine\n");
    await ran(omh, shell(omh, CHECK));

    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    expect(asked(omh)).toEqual([]);
  });
});

describe("a push the guard asks about", () => {
  /** A quest whose check failed on the commit, then a push. */
  async function pushRed(options: StartOptions) {
    const omh = await questing(options);
    await ran(omh, shell(omh, CHECK), { exitCode: 1, output: "118 pass\n2 fail\n" });
    const question = expect.stringMatching(/^The check fails on .+: 2 fail\. Push anyway\?$/);
    return { omh, question, outcome: await ran(omh, shell(omh, "git push")) };
  }

  test("runs on the user's yes, which the row records as confirmed", async () => {
    const { omh, question, outcome } = await pushRed(answers({ kind: "option", id: "push" }));
    await using _ = omh;

    expect(outcome).toEqual(allowed);
    expect(asked(omh).map((call) => call.args[1])).toEqual([
      {
        text: question,
        options: [
          { id: "push", label: "Push" },
          { id: "cancel", label: "Don't push" },
        ],
      },
    ]);
    expect(await shipRows(omh)).toMatchObject([
      { verdict: "confirmed", rule: "red", reason: question },
    ]);
  });

  test("then opened as a PR asks nothing more, until another commit", async () => {
    const { omh } = await pushRed(answers({ kind: "option", id: "push" }));
    await using _ = omh;

    expect(await ran(omh, shell(omh, "gh pr create --fill"))).toEqual(allowed);
    expect(asked(omh)).toHaveLength(1);
    expect(await verdicts(omh)).toEqual(["confirmed", "ok"]);

    await commit(omh, "b.ts");
    expect(await ran(omh, shell(omh, "git push"))).toMatchObject({ kind: "refused" });
  });

  test("and that failed is asked about again", async () => {
    await using omh = await questing({
      ...answers({ kind: "option", id: "push" }),
      options: {},
    });
    await ran(omh, shell(omh, "git push"), { exitCode: 1 });
    await ran(omh, shell(omh, "git push"));
    expect(asked(omh)).toHaveLength(2);
  });

  test.each([
    ["no", { kind: "option", id: "cancel" }, "declined", "They said no."],
    ["words", { kind: "text", text: "fix it first" }, "declined", 'They answered: "fix it first".'],
    ["nothing", { kind: "dismissed" }, "refused", "They gave no answer."],
  ] as const)("is refused when the user says %s", async (_, answer, verdict, said) => {
    const { omh, question, outcome } = await pushRed(answers(answer));
    await using _omh = omh;

    expect(outcome).toMatchObject({ kind: "refused", reason: expect.stringContaining(said) });
    expect(await shipRows(omh)).toMatchObject([{ verdict, rule: "red", reason: question }]);
  });

  test("tells the Conductor what OMH asked and what the user said", async () => {
    await using omh = await questing({
      ...answers({ kind: "option", id: "cancel" }),
      options: {},
    });
    expect(await ran(omh, shell(omh, "git push"))).toMatchInlineSnapshot(`
      {
        "kind": "refused",
        "reason": 
      "OMH asked the user: No project check found (set \`check\`, or add a Checks section to AGENTS.md). Push unverified?

      They said no. Settle it with them before you push again."
      ,
      }
    `);
    expect(await rules(omh)).toEqual(["no-check"]);
  });

  test("in a session with no quest, writes no row", async () => {
    await using omh = await startOnFake({
      modules: [receipts, shipGuard],
      options: { check: CHECK },
      ...answers({ kind: "option", id: "push" }),
    });
    await commit(omh, "a.ts");

    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    expect(asked(omh)).toHaveLength(1);
    expect(await omh.rows()).toEqual([]);
  });

  test.each([
    ["the host drops the call", (_: Started, call: AbortController) => call.abort()],
    ["the plugin stops", (omh: Started) => omh.stop()],
  ])("is refused, with no question left open, when %s", async (_, end) => {
    const opened = Promise.withResolvers<void>();
    const never = () => {
      opened.resolve();
      return new Promise<never>(() => {});
    };
    await using omh = await questing({ options: {}, script: { ask: never } });
    const call = new AbortController();

    const outcome = omh.driver.emitToolBefore(shell(omh, "git push"), call.signal);
    await opened.promise;
    expect(await openQuestion(omh)).toBe(true);
    await end(omh, call);

    expect(await outcome).toMatchObject({ kind: "refused" });
    expect(await openQuestion(omh)).toBe(false);
    expect(await verdicts(omh)).toEqual(["refused"]);
  });
});

describe("shipped", () => {
  test("is raised with the pushed commit's tree by a push that exits 0, and by no other", async () => {
    await using omh = await questing();
    const shippedTree = async () => (await omh.ctx.runner.read("s1"))?.shippedTree;
    await ran(omh, shell(omh, CHECK));

    await ran(omh, shell(omh, "git push"), { exitCode: 1 });
    await ran(omh, shell(omh, "git push"), { exitCode: null, ms: null });
    await ran(omh, shell(omh, "git status"));
    expect(await shippedTree()).toBeUndefined();

    await writeFile(join(omh.repo.path, "later.ts"), "export {};\n");
    await ran(omh, shell(omh, "git push 2>&1 | tail -2"));
    expect(await shippedTree()).toBe(await headOf(omh));
    expect(await verdicts(omh)).toEqual(["ok", "ok", "ok"]);
  });

  test("is not raised by a failed push piped into tail, which runs with pipefail", async () => {
    await using omh = await questing();
    await ran(omh, shell(omh, CHECK));
    const failed = { exitCode: 1, output: "! [rejected] main -> main (fetch first)\n" };

    const piped = { ...allowed, pipefail: true } as const;
    expect(await ran(omh, shell(omh, "git push 2>&1 | tail -5"), failed)).toEqual(piped);
    expect((await omh.ctx.runner.read("s1"))?.shippedTree).toBeUndefined();

    for (const line of ["git push", "git push | head -5", "git log | head -1; git push | tail"]) {
      expect(await omh.driver.emitToolBefore(shell(omh, line))).toEqual(allowed);
    }
  });

  test("names the work tree too, while it holds nothing of the quest's that the commit lacks", async () => {
    await using omh = await questing();
    const shippedWork = async () => (await omh.ctx.runner.read("s1"))?.shippedWork;
    await ran(omh, shell(omh, CHECK));
    await ran(omh, shell(omh, "git push"));
    expect(await shippedWork()).toBeUndefined();

    // A pass on the commit lets the push run, with the quest's own new file still uncommitted.
    await commit(omh, "b.ts");
    await ran(omh, shell(omh, CHECK));
    await writeFile(join(omh.repo.path, "c.ts"), "export {};\n");
    await ran(omh, shell(omh, "git push"));
    expect(await shippedWork()).toBeUndefined();
    expect(await verdicts(omh)).toEqual(["ok", "ok"]);

    await using beside = await questing({}, { "notes.md": "mine\n" });
    await beside.repo.git("stash", "--include-untracked", "-q");
    await ran(beside, shell(beside, CHECK));
    await beside.repo.git("stash", "pop", "-q");
    const work = await treeHash(beside.repo.path);
    await ran(beside, shell(beside, "git push"));
    expect((await beside.ctx.runner.read("s1"))?.shippedWork).toBe(
      work.kind === "ok" ? work.tree : "no tree"
    );
  });

  test("names the tree the guard judged, not one committed later in the line", async () => {
    await using omh = await questing();
    await ran(omh, shell(omh, CHECK));
    const judged = await headOf(omh);

    const line = shell(omh, "git push && git commit -qam later");
    expect(await omh.driver.emitToolBefore(line)).toEqual(allowed);
    await commit(omh, "later.ts");
    await omh.driver.emitToolAfter(line, { exitCode: 0, output: "", ms: 1_000 });

    expect((await omh.ctx.runner.read("s1"))?.shippedTree).toBe(judged);
  });

  test("names the new commit when the user lets a commit and its push run in one line", async () => {
    await using omh = await questing({
      ...answers({ kind: "option", id: "push" }),
      options: {},
    });
    const line = shell(omh, "git commit -qam x && git push");
    expect(await omh.driver.emitToolBefore(line)).toEqual(allowed);
    await commit(omh, "x.ts");
    await omh.driver.emitToolAfter(line, { exitCode: 0, output: "", ms: 1_000 });

    expect((await omh.ctx.runner.read("s1"))?.shippedTree).toBe(await headOf(omh));
  });
});
