import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { keepCheck } from "../gate/kept-check";
import type { Receipt } from "../graph/quest";
import { MODULES, wire } from "../plugin";
import {
  callsTo,
  conductorIdle,
  type GitRepo,
  gitRepo,
  questOf,
  questState,
  rowsOf,
  type Started,
  shExec,
  shell,
  startOnFake,
  treeOf,
  userPrompt,
} from "../testing";
import { createFacts } from "./facts";

const live = () => new AbortController().signal;
const posted = (omh: Started) =>
  omh.driver.calls.flatMap((call) => (call.method === "postNotice" ? [call.args[1].label] : []));

/** An untracked repo with no commit inside the work tree, which git refuses to add. */
async function breakTree(repo: GitRepo): Promise<void> {
  await mkdir(join(repo.path, "nested"));
  await repo.git("init", "-q", "nested");
}

test("a stop's facts hold the tree as it is, changed since the quest started", async () => {
  await using omh = await startOnFake({ options: { check: "bun run check" } });
  const facts = createFacts(omh.ctx);
  const startTree = await treeOf(omh.repo.path);
  const background = { reports: 1, shells: ["npm run dev", "npm run codegen"] };
  const still = await facts(questState({ startTree }), conductorIdle({ background }), live());
  await writeFile(join(omh.repo.path, "a.ts"), "export const a = 1;\n");

  expect(still).toEqual({
    kind: "ok",
    stop: {
      tree: startTree,
      changed: false,
      needsCheck: true,
      asking: false,
      goalActive: false,
      background: { reports: 1, shells: 2 },
      checking: false,
    },
  });
  expect(await facts(questState({ startTree }), conductorIdle(), live())).toMatchObject({
    stop: { tree: await treeOf(omh.repo.path), changed: true },
  });
});

test("a stop needs its check once something names one, until that very check passes on the tree", async () => {
  await using omh = await startOnFake();
  const facts = createFacts(omh.ctx);
  const tree = await treeOf(omh.repo.path);
  const run = (command: string, overrides: Partial<Receipt> = {}): Receipt => ({
    ...{ command, exit: 0, tree, tail: "", ms: 1, at: 0, by: "omh" },
    check: { command, source: "kept" },
    ...overrides,
  });
  const needsCheck = async (...receipts: Receipt[]) => {
    const read = await facts(questState({ receipts }), conductorIdle(), live());
    return read.kind === "ok" && read.stop.needsCheck;
  };

  expect(await needsCheck()).toBe(false);
  await keepCheck(omh.ctx.dir, null, 0);
  expect(await needsCheck()).toBe(false);
  await keepCheck(omh.ctx.dir, "npm test", 0);
  expect(await needsCheck()).toBe(true);
  expect(await needsCheck(run("npm test", { exit: 1 }))).toBe(true);
  expect(await needsCheck(run("npm test", { tree: "another" }))).toBe(true);
  expect(await needsCheck(run("make"))).toBe(true);
  expect(await needsCheck(run("npm test"))).toBe(false);
});

test("a shell left running is the Conductor's own run of the check by its line, for as long as something names that check", async () => {
  await using omh = await startOnFake({ options: { checkMatch: "npm test --shard \\d" } });
  const facts = createFacts(omh.ctx);
  const checking = async (...shells: string[]) => {
    const idle = conductorIdle({ cwd: "/link/to/root", background: { reports: 0, shells } });
    const read = await facts(questState(), idle, live());
    return read.kind === "ok" && read.stop.checking;
  };

  expect(await checking("npm test")).toBe(false);
  await keepCheck(omh.ctx.dir, "npm test", 0);
  expect(await checking()).toBe(false);
  expect(await checking("npm run dev", "")).toBe(false);
  expect(await checking("npm run dev", "npm test")).toBe(true);
  expect(await checking(`cd ${omh.ctx.root} && npm test | tail -5`)).toBe(true);
  expect(await checking("cd /link/to/root && npm test")).toBe(true);
  expect(await checking("cd web && npm test")).toBe(false);
  expect(await checking("npm test --shard 2")).toBe(true);
  await keepCheck(omh.ctx.dir, null, 0);
  expect(await checking("npm test")).toBe(false);
});

test("an open form and a running goal are read from the host at each stop", async () => {
  await using omh = await startOnFake();
  const facts = createFacts(omh.ctx);
  const pending = async () => {
    const read = await facts(questState(), conductorIdle(), live());
    return read.kind === "ok" && [read.stop.asking, read.stop.goalActive];
  };

  omh.driver.setOpenQuestion({ id: "s1" }, true);
  expect(await pending()).toEqual([true, false]);
  omh.driver.setOpenQuestion({ id: "s1" }, false);
  omh.driver.setGoal({ id: "s1" }, { text: "Make the suite pass" });
  expect(await pending()).toEqual([false, true]);
  omh.driver.setGoal({ id: "s1" }, undefined);
  expect(await pending()).toEqual([false, false]);
});

test("stops whose tree cannot be hashed stay at build, and tell the Conductor once per quest", async () => {
  await using omh = await startOnFake({ parts: wire });
  await omh.driver.emitUserPrompt(userPrompt("Fix the failing test"));
  await breakTree(omh.repo);

  await omh.driver.emitIdle(conductorIdle());
  await omh.driver.emitIdle(conductorIdle());

  expect(await omh.ctx.runner.read("s1")).toMatchObject({ node: "build" });
  expect(posted(omh)).toEqual(["OMH ! no tree hash: this stop is unverified"]);
  const rows = await omh.rows();
  expect(rows.map((row) => row.kind)).toEqual(["start", "fault", "fault"]);
  expect(rows.at(-1)).toMatchObject({ during: "facts", reason: expect.stringContaining("nested") });
});

test("a stop that waits, and would verify nothing anyway, posts nothing, and the next one tells", async () => {
  await using omh = await startOnFake({ options: { check: "npm test" } });
  await breakTree(omh.repo);
  const facts = createFacts(omh.ctx);
  const session = { id: "s1" };

  await facts(questState(), conductorIdle({ background: { reports: 1, shells: [] } }), live());
  const checking = conductorIdle({ background: { reports: 0, shells: ["npm test"] } });
  await facts(questState(), checking, live());
  omh.driver.setGoal(session, { text: "Make the suite pass" });
  await facts(questState(), conductorIdle(), live());
  omh.driver.setGoal(session, undefined);
  omh.driver.setOpenQuestion(session, true);
  await facts(questState(), conductorIdle(), live());
  expect(posted(omh)).toEqual([]);

  omh.driver.setOpenQuestion(session, false);
  await facts(questState(), conductorIdle(), live());
  expect(posted(omh)).toHaveLength(1);
});

test("the next quest, or another session, is told again", async () => {
  await using omh = await startOnFake();
  await breakTree(omh.repo);
  const facts = createFacts(omh.ctx);
  const other = conductorIdle({ session: { id: "s2" } });

  await facts(questState({ quest: 1 }), conductorIdle(), live());
  await facts(questState({ quest: 2 }), conductorIdle(), live());
  await facts(questState({ quest: 2 }), conductorIdle(), live());
  await facts(questState({ session: "s2", quest: 2 }), other, live());

  expect(posted(omh)).toHaveLength(3);
});

test("a hash that an interrupt cut short posts nothing, and the next stop still tells", async () => {
  await using omh = await startOnFake();
  await breakTree(omh.repo);
  const facts = createFacts(omh.ctx);

  expect(await facts(questState(), conductorIdle(), AbortSignal.abort())).toMatchObject({
    kind: "no-tree",
  });
  expect(posted(omh)).toEqual([]);
  await facts(questState(), conductorIdle(), live());
  expect(posted(omh)).toHaveLength(1);
});

describe("a stop on a commit that a remote already has (#165)", () => {
  const CHECK = "test ! -e red.ts";
  const PULL = "git pull -q --ff-only origin main";
  const commitAs = (file: string) => `git add -A && git commit -qm ${file}`;

  /**
   * A quest in a repo on `main`, one commit behind its `origin`: there someone has added `red.ts`, which
   * fails the check. `origin` has a branch `feat` too, with a file of its own. `before` lists the files
   * that the user left uncommitted before the quest.
   */
  async function behind(...before: string[]) {
    const repo = await gitRepo();
    const { git } = repo;
    const commit = async (file: string) => {
      await writeFile(join(repo.path, file), `${file}\n`);
      await git("add", "-A");
      await git("commit", "-qm", file);
    };
    // So a line that the Conductor runs can commit too.
    await git("config", "user.name", "OMH");
    await git("config", "user.email", "omh@example.com");
    const origin = join(repo.path, ".git", "origin.git");
    await git("init", "-q", "--bare", origin);
    await git("remote", "add", "origin", origin);
    await commit("a.ts");
    await commit("b.ts");
    await git("branch", "-M", "main");
    await git("switch", "-qc", "feat");
    await commit("feat.ts");
    await git("switch", "-q", "--detach", "main");
    await commit("red.ts");
    await git("push", "-q", "origin", "feat", "HEAD:refs/heads/main");
    await git("switch", "-q", "main");
    await git("branch", "-qD", "feat");

    const omh = await startOnFake({
      repo,
      modules: MODULES,
      parts: wire,
      options: { check: CHECK, flags: { critic: false } },
      script: { exec: shExec },
    });
    for (const file of before) await writeFile(join(repo.path, file), `${file}, by the user\n`);
    await omh.driver.emitUserPrompt(userPrompt("Do it"));
    /** Each line in the Conductor's shell, for real. */
    const sh = async (...lines: string[]) => {
      for (const line of lines) {
        const call = shell(omh, line);
        expect(await omh.driver.emitToolBefore(call)).toEqual({ kind: "allowed" });
        const done = await shExec(line, { cwd: repo.path, timeoutMs: 10_000 });
        expect({ line, ...done }).toEqual({ line, exitCode: 0, output: "" });
        await omh.driver.emitToolAfter(call, { exitCode: 0, output: "", ms: 1 });
      }
    };
    const edit = async (file: string) => {
      const call = shell(omh, "", { tool: "edit", kind: "edit", paths: [file] });
      await omh.driver.emitToolBefore(call);
      await writeFile(join(repo.path, file), `${file}\n`);
      await omh.driver.emitToolAfter(call, { exitCode: null, output: "", ms: null });
    };
    /** What a stop, with these shells left running, made of the quest. */
    const stop = async (...shells: string[]) => {
      await omh.driver.emitIdle(conductorIdle({ background: { reports: 0, shells } }));
      const { node, outcome } = await questOf(omh);
      return { node, outcome, runs: callsTo(omh, "exec").length, notices: posted(omh) };
    };
    return { ...omh, sh, edit, stop };
  }

  test.each([
    ["a pull of main", PULL],
    ["a switch to a published branch", "git switch -q feat"],
    ["a checkout of an older commit", "git switch -q --detach HEAD~1"],
  ])("runs no check and says nothing after %s", async (_, line) => {
    await using omh = await behind();
    await omh.sh(line);

    expect(await omh.stop()).toEqual({ node: "done", outcome: "no-change", runs: 0, notices: [] });
  });

  test("runs none beside what the user left uncommitted either, until the quest changes that", async () => {
    await using omh = await behind("a.ts", "notes.md");
    await omh.sh(PULL);
    expect(await omh.stop()).toMatchObject({ node: "done", outcome: "no-change", runs: 0 });

    await omh.sh("echo more >> notes.md");
    expect(await omh.stop()).toMatchObject({ node: "build", runs: 1 });
  });

  test.each([
    ["one commit ahead of it", [PULL, `touch c.ts && ${commitAs("c.ts")}`]],
    ["beside an uncommitted file", [PULL, "touch notes.md"]],
    ["merged into a published branch", ["git switch -q feat", "git merge -q origin/main"]],
    ["with no remote left to go by", [PULL, "git remote remove origin"]],
    [
      "when git can't read what a remote has",
      [PULL, `echo ${"1".repeat(40)} > .git/refs/remotes/origin/lost`],
    ],
  ])("runs the check %s", async (_, lines) => {
    await using omh = await behind();
    await omh.sh(...lines);

    expect(await omh.stop()).toMatchObject({ node: "build", runs: 1 });
  });

  test("runs none beside a shell either: what its end brings goes on in a next quest", async () => {
    await using omh = await behind();
    await omh.sh(PULL);

    expect(await omh.stop("npm install")).toMatchObject({ node: "done", runs: 0 });
    await omh.sh("touch package-lock.json");
    expect(await omh.stop()).toMatchObject({ node: "build", runs: 1 });
  });

  test("runs the check in a quest whose own work it has checked before, whatever made that", async () => {
    await using omh = await behind();
    await omh.sh(`git switch -qc fix && touch c.ts && ${commitAs("c.ts")}`);
    expect(await omh.stop()).toMatchObject({ node: "ready", runs: 1 });
    await omh.sh("git switch -q main", PULL);

    expect(await omh.stop()).toMatchObject({ node: "build", runs: 2 });
  });

  test("runs none for a prompt that leaves the work before it on its branch", async () => {
    await using omh = await behind();
    await omh.sh("git switch -qc fix");
    await omh.edit("c.ts");
    await omh.sh(commitAs("c.ts"));
    expect(await omh.stop()).toMatchObject({ node: "ready", runs: 1 });
    await omh.driver.emitUserPrompt(userPrompt("Leave it there, and pull main"));
    await omh.sh("git switch -q main", PULL);

    expect(await omh.stop()).toMatchObject({ node: "done", outcome: "no-change", runs: 1 });
  });

  test("runs the check on the quest's own edits when they went out by a command the guard can't see", async () => {
    await using omh = await behind();
    await omh.sh("git switch -qc fix");
    await omh.edit("red.ts");
    await omh.sh(commitAs("red.ts"), "bash -c 'git push -q origin fix'");

    expect(await omh.stop()).toMatchObject({
      node: "build",
      runs: 1,
      notices: [expect.any(String), expect.stringContaining("round 1 of 3")],
    });
    expect(await rowsOf(omh, "ship")).toEqual([]);
  });

  describe("ends a quest that pushed its work as shipped", () => {
    async function pushed() {
      const omh = await behind();
      await omh.sh("git switch -qc fix");
      await omh.edit("c.ts");
      await omh.sh(commitAs("c.ts"), "git push -q origin fix");
      return omh;
    }
    /** The one run is the push's own. */
    const SHIPPED = { node: "done", outcome: "shipped", runs: 1 };

    test.each([
      ["on that work", []],
      ["back on main as it was", ["git switch -q main"]],
      ["back on main with others' work in it", ["git switch -q main", PULL]],
    ])("%s, also beside a dev server", async (_, lines) => {
      await using omh = await pushed();
      await omh.sh(...lines);

      expect(await omh.stop("npm run dev")).toMatchObject(SHIPPED);
    });

    test("once the Conductor's own run of the check in the background has ended", async () => {
      await using omh = await pushed();
      await omh.sh("git switch -q main");

      expect(await omh.stop(CHECK)).toMatchObject({ node: "build", runs: 1 });
      expect(await omh.stop()).toMatchObject(SHIPPED);
    });
  });
});
