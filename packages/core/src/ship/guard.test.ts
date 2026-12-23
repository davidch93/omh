import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { keepCheck, keptFile, readKept } from "../gate/kept-check";
import { receipts } from "../gate/receipts";
import { treeHash, treeIn } from "../git";
import { AGENT, type Answer, type Notice, type SessionRef, type ToolCall } from "../host/types";
import { MODULES, start, wire } from "../plugin";
import { report } from "../report/report";
import { reviewNotice } from "../review/notices";
import {
  conductorIdle,
  createFakeHost,
  type FakeScripts,
  gitRepo,
  linkedWorktree,
  ran,
  type Started,
  type StartOptions,
  shell,
  startOnFake,
  tempDir,
  userPrompt,
} from "../testing";
import type { RowOf } from "../trace/rows";
import { shipGuard } from "./guard";
import { checkPassed, reviewing, runningCheck, uncheckedPush } from "./notices";

const CHECK = "bun run check";

/**
 * OMH with the receipts and the ship guard, one commit, and a quest started in `s1`, on a work tree
 * that also holds `uncommitted`. The Critic is off unless `options` turn it on, so a push waits for
 * the check alone.
 */
async function questing(
  { options = { check: CHECK }, ...rest }: StartOptions = {},
  uncommitted: Record<string, string> = {}
): Promise<Started> {
  const modules = [shipGuard, receipts];
  const omh = await startOnFake({
    modules,
    ...rest,
    options: { flags: { critic: false }, ...(options as object) },
  });
  await commit(omh, "a.ts");
  for (const [file, text] of Object.entries(uncommitted)) {
    await writeFile(join(omh.repo.path, file), text);
  }
  await omh.driver.emitUserPrompt(userPrompt("Push the branch"));
  return omh;
}

/** Writes `file` and commits the whole work tree. */
async function commit({ repo }: Pick<Started, "repo">, file: string): Promise<void> {
  await writeFile(join(repo.path, file), `// ${randomUUID()}\n`);
  await repo.git("add", "-A");
  await repo.git("commit", "-qm", file);
}

const headOf = async (omh: Started) => (await omh.repo.git("rev-parse", "HEAD^{tree}")).trim();

const shipRows = async (omh: Started) =>
  (await omh.rows()).filter((row): row is RowOf<"ship"> => row.kind === "ship");

const rules = async (omh: Started) => (await shipRows(omh)).map((row) => row.rule);
const verdicts = async (omh: Started) => (await shipRows(omh)).map((row) => row.verdict);
const asked = (omh: Started) => omh.driver.calls.filter((call) => call.method === "ask");
const execs = (omh: Started) => omh.driver.calls.filter((call) => call.method === "exec");
const notices = (omh: Started) =>
  omh.driver.calls.flatMap((call) => (call.method === "postNotice" ? [call.args[1]] : []));
/** What a push made OMH do, its notices aside. */
const steps = ({ calls }: Started["driver"]) =>
  calls.map((call) => call.method).filter((method) => method !== "postNotice");
const openQuestion = (omh: Started) => omh.ctx.host.hasOpenQuestion({ id: "s1" });
const answers = (answer: Answer): StartOptions => ({ script: { ask: () => answer } });
const allowed = { kind: "allowed" } as const;

/**
 * Resolves once two calls have posted the notice that comes right before a call waits for the check
 * or the Critic. A scripted run that ends sooner can be over before a slow second call joins it.
 */
function bothWaiting({ ctx: { host } }: Started): Promise<void> {
  const both = Promise.withResolvers<void>();
  const post = host.postNotice.bind(host);
  let waiting = 0;
  host.postNotice = async (session, notice) => {
    await post(session, notice);
    waiting += 1;
    if (waiting === 2) both.resolve();
  };
  return both.promise;
}

/** What the Conductor reads for a call that may not run. */
async function refusalOf(omh: Started, call: ToolCall): Promise<string> {
  const outcome = await ran(omh, call);
  return outcome.kind === "refused" ? outcome.reason : "";
}

describe("a push by the Conductor", () => {
  test("runs once the Conductor's own run of the check has passed on the commit", async () => {
    await using omh = await questing({ now: () => 7_000 });
    const tree = await headOf(omh);
    await ran(omh, shell(omh, CHECK));

    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);

    const push = { v: 1, kind: "ship", ts: 7_000, session: "s1", quest: 1 } as const;
    expect(await shipRows(omh)).toEqual([{ ...push, command: "git push", tree, verdict: "ok" }]);
    expect(omh.driver.calls).toEqual([]);
  });

  test("is judged on the commit, not on the working tree the check passed on", async () => {
    await using omh = await questing();
    await writeFile(join(omh.repo.path, "a.ts"), "export const fixed = true;\n");
    await ran(omh, shell(omh, CHECK));

    expect(await ran(omh, shell(omh, "git push"))).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(" leaves out a.ts."),
    });
    expect(await rules(omh)).toEqual(["uncommitted"]);
    await omh.repo.git("commit", "-qam", "fix");
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
  });

  test("chained after a commit or a pull is refused, though the old commit passed", async () => {
    await using omh = await questing();
    await ran(omh, shell(omh, CHECK));

    for (const line of [
      "git commit -am x && git push",
      "git pull --rebase && git push",
      "uv run git commit -am x && git push",
    ]) {
      expect(await ran(omh, shell(omh, line))).toMatchObject({
        kind: "refused",
        reason: expect.stringContaining("Commit first, then push in a separate command"),
      });
    }
    expect(await rules(omh)).toEqual(["commit-first", "commit-first", "commit-first"]);
    expect(await ran(omh, shell(omh, "git push && git status"))).toEqual(allowed);
  });

  test("from another worktree is judged on that worktree's commit, however the line gets there", async () => {
    await using omh = await questing(answers({ kind: "option", id: "cancel" }));
    await ran(omh, shell(omh, CHECK));
    await using other = await linkedWorktree(omh.repo);
    await commit({ repo: other }, "b.ts");
    const pushes = [
      shell({ repo: other }, "git push"),
      shell(omh, `cd ${other.path} && git push`),
      shell(omh, `git -C ${other.path} push`),
    ];
    const read: string[] = [];
    for (const call of pushes) read.push(await refusalOf(omh, call));

    expect(read[0]).toStartWith(`OMH: this push runs in \`${other.path}\`, and this session`);
    const question = expect.stringContaining(`the commit you're pushing from \`${other.path}\``);
    expect(read.slice(1)).toEqual([question, question]);
    expect(await verdicts(omh)).toEqual(["refused", "declined", "declined"]);
    expect(await rules(omh)).toEqual(pushes.map(() => "elsewhere"));
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
  });

  test("from another worktree is refused once in a quest, with the move there, and then the user's to allow", async () => {
    await using omh = await questing(answers({ kind: "option", id: "push" }));
    await using other = await linkedWorktree(omh.repo);
    await using third = await linkedWorktree(omh.repo);
    await commit({ repo: other }, "b.ts");
    await commit({ repo: third }, "c.ts");
    await mkdir(join(other.path, "sub"));

    // From a folder in it, the move is to its top, where OMH counts a run of the check.
    const said = await refusalOf(omh, shell(omh, `cd ${join(other.path, "sub")} && git push`));
    expect(said).toContain(`Move this session into \`${other.path}\` with`);
    expect(asked(omh)).toEqual([]);

    expect(await ran(omh, shell({ repo: other }, "git push"))).toEqual(allowed);
    expect(await ran(omh, shell({ repo: third }, "git push"))).toEqual(allowed);
    expect(asked(omh)).toHaveLength(2);
    expect(await verdicts(omh)).toEqual(["refused", "confirmed", "confirmed"]);

    await omh.driver.emitUserPrompt(userPrompt("Plan the next change", { agent: AGENT.plan }));
    await commit({ repo: other }, "d.ts");
    expect(await ran(omh, shell({ repo: other }, "git push"))).toMatchObject({ kind: "refused" });
    expect(asked(omh)).toHaveLength(2);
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

  test("when the working tree cannot be hashed runs on a passing commit, and is refused on another", async () => {
    await using omh = await questing();
    await ran(omh, shell(omh, CHECK));
    await writeFile(join(omh.repo.path, ".git", "index"), "not an index");
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);

    await using unchecked = await questing();
    await writeFile(join(unchecked.repo.path, ".git", "index"), "not an index");
    expect(await ran(unchecked, shell(unchecked, "git push"))).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("has no passing check. Run `bun run check` on it"),
    });
    expect(await rules(unchecked)).toEqual(["no-receipt"]);
    expect(unchecked.driver.calls).toEqual([]);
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

describe("a push by a subagent", () => {
  /** A call that `mine` makes in a session below the Conductor's. */
  const mine = (omh: Started, command: string, session = { id: "s2", parentID: "s1" }) =>
    shell(omh, command, { agent: "mine", session });
  const under = (top: string | undefined, script: FakeScripts = {}): StartOptions => ({
    script: { ...script, topAgent: () => top },
  });

  test("of the Conductor's is refused, whatever it pushes and from where, with what to do instead", async () => {
    await using omh = await questing(under(AGENT.conductor));
    await using other = await linkedWorktree(omh.repo);
    await ran(omh, shell(omh, CHECK));

    expect(await refusalOf(omh, mine(omh, "git push"))).toMatchInlineSnapshot(
      `"OMH: a subagent may not push, because OMH checks and reviews what the Conductor pushes. Commit your work, and say in your report that it is ready to push."`
    );
    const refused = { kind: "refused", reason: expect.stringContaining("a subagent may not push") };
    for (const line of [
      "git add -A && git commit -qm x && git push",
      "timeout 60 git push origin HEAD",
      "gh pr create --fill",
      `cd ${other.path} && git push`,
    ]) {
      expect(await ran(omh, mine(omh, line))).toMatchObject(refused);
    }
    expect(await shipRows(omh)).toEqual([]);
    expect(omh.driver.calls).toEqual([]);
  });

  test("is refused by who runs the session at its top, however deep it works", async () => {
    const seen: SessionRef[] = [];
    const topAgent = (session: SessionRef) => {
      seen.push(session);
      return AGENT.conductor;
    };
    await using omh = await questing({ script: { topAgent } });
    const deeper = { id: "s3", parentID: "s2" };

    expect(await ran(omh, mine(omh, "git push", deeper))).toMatchObject({ kind: "refused" });
    expect(seen).toEqual([deeper]);
  });

  test("is refused when the host can't tell whom it works for", async () => {
    await using omh = await questing(under(undefined));

    expect(await ran(omh, mine(omh, "git push"))).toMatchObject({ kind: "refused" });
  });

  test("of another agent's runs, also in a session that has a quest", async () => {
    await using omh = await questing(under("build"));

    expect(await ran(omh, mine(omh, "git push"))).toEqual(allowed);
    expect((await omh.ctx.runner.read("s1"))?.shippedTree).toBeUndefined();
  });

  test("is the only call of its that asks the host whom it works for", async () => {
    // The fake rejects a question that no script answers.
    await using omh = await questing();

    for (const line of [CHECK, "git commit -qm x", "git push --dry-run"]) {
      expect(await ran(omh, mine(omh, line))).toEqual(allowed);
    }
  });

  test("leaves its commit to the Conductor's push, which is checked and reviewed as any other", async () => {
    await using omh = await questing({
      options: { check: CHECK, flags: { critic: true } },
      ...under(AGENT.conductor, {
        exec: () => ({ exitCode: 0 }),
        createHelper: () => ({ submits: [{ defects: [] }] }),
      }),
    });
    await commit(omh, "by-mine.ts");
    expect(await ran(omh, mine(omh, "git push"))).toMatchObject({ kind: "refused" });
    expect(steps(omh.driver)).toEqual([]);

    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);

    expect(steps(omh.driver).sort()).toEqual(["createHelper", "exec"]);
    expect(await verdicts(omh)).toEqual(["ok"]);
  });
});

describe("a push that names another branch or tag", () => {
  /**
   * A quest on `main`, whose commit has passed. `other` holds a commit that nothing checked, and the
   * tag `v1` names it. The tag `v0` names the commit of `main`.
   */
  async function branched(): Promise<Started> {
    const omh = await questing({
      options: { check: CHECK, flags: { critic: true } },
      script: {
        exec: () => ({ exitCode: 0 }),
        createHelper: () => ({ submits: [{ defects: [] }] }),
      },
    });
    await omh.repo.git("branch", "-M", "main");
    await omh.repo.git("tag", "v0");
    await omh.repo.git("switch", "-qc", "other");
    await commit(omh, "other.ts");
    await omh.repo.git("tag", "v1");
    await omh.repo.git("switch", "-q", "main");
    await ran(omh, shell(omh, CHECK));
    return omh;
  }

  test("is refused, with no check run, no review and no question", async () => {
    await using omh = await branched();
    for (const [line, named] of [
      ["git push origin other", "`other`"],
      ["git push origin main other", "`other`"],
      ["git push --force-with-lease=main origin main other 2>&1 | tail -5", "`other`"],
      ["git push origin other:release", "`other`"],
      ["git push origin v1", "`v1`"],
      ["git push origin tag v1", "`v1`"],
      ["git push --tags", "every tag"],
      ["git push --all origin", "every branch"],
      ["git push origin +:", "every branch"],
      ["git push --mirror origin", "every branch and tag"],
      ["git push origin other && git push origin main", "`other`"],
      ["git push origin other; gh pr create --head other", "`other`"],
    ] as const) {
      expect([line, await ran(omh, shell(omh, line))]).toEqual([
        line,
        { kind: "refused", reason: expect.stringContaining(`: ${named}. `) },
      ]);
    }
    expect(new Set(await rules(omh))).toEqual(new Set(["other-commit"]));
    expect(omh.driver.calls).toEqual([]);
  });

  test("is refused over a name that git can't read until the line runs, and goes out once it can", async () => {
    await using omh = await branched();
    for (const [line, named] of [
      ["git tag v2 && git push origin v2", "`v2`"],
      ["git push origin main no-such-branch", "`no-such-branch`"],
      ['git push -u origin "$BRANCH"', "`$BRANCH`"],
      ["git push -u origin $(git branch --show-current)", "`$(…)`"],
    ] as const) {
      expect([line, await ran(omh, shell(omh, line))]).toEqual([
        line,
        { kind: "refused", reason: expect.stringContaining(` read ${named} `) },
      ]);
    }
    expect(new Set(await rules(omh))).toEqual(new Set(["unreadable"]));

    await omh.repo.git("tag", "v2");
    expect(await ran(omh, shell(omh, "git push origin v2"))).toEqual(allowed);
    expect(omh.driver.calls).toEqual([]);
  });

  test("is judged as any other when the names are of the checked-out commit", async () => {
    await using omh = await branched();
    for (const line of [
      "git push",
      "git push origin main",
      "git push -u origin main 2>&1 | tail -5",
      "git push origin HEAD:release",
      "git push origin :old",
      "git push origin v0",
      "git push origin main tag v0",
    ]) {
      // Each fails, since a commit that went out needs no pass.
      expect([line, await ran(omh, shell(omh, line), { exitCode: 1 })]).toMatchObject([
        line,
        allowed,
      ]);
    }
    expect(new Set(await verdicts(omh))).toEqual(new Set(["ok"]));
  });

  test("is refused after the checked-out commit went out, and goes out on its own check", async () => {
    await using omh = await branched();
    expect(await ran(omh, shell(omh, "git push origin main"))).toEqual(allowed);
    expect(await ran(omh, shell(omh, "git push origin main other"))).toMatchObject({
      kind: "refused",
    });
    expect(execs(omh)).toEqual([]);

    await omh.repo.git("switch", "-q", "other");
    expect(await ran(omh, shell(omh, "git push origin other"))).toEqual(allowed);

    expect(execs(omh)).toHaveLength(1);
    expect((await shipRows(omh)).at(-1)).toMatchObject({ verdict: "ok", tree: await headOf(omh) });
    expect(await rules(omh)).toEqual([undefined, "other-commit", undefined]);
  });

  test("is refused over the commit that a push beside it sends from another worktree", async () => {
    await using omh = await branched();
    await using other = await linkedWorktree(omh.repo, "other");
    for (const [line, named] of [
      [`git -C ${other.path} push && git push`, "the commit"],
      [`git -C ${other.path} push origin other && git push origin main`, "`other`"],
    ] as const) {
      expect([line, await ran(omh, shell(omh, line))]).toEqual([
        line,
        { kind: "refused", reason: expect.stringContaining(`: ${named} in \`${other.path}\`. `) },
      ]);
    }
  });
});

describe("a push sent beside a command that can move HEAD", () => {
  /** A call of step `m1`, which the host runs beside every other one of that step. */
  const beside = (omh: Started, line: string, overrides: Partial<ToolCall> = {}) =>
    shell(omh, line, { step: "m1", ...overrides });
  const push = (omh: Started) => ran(omh, beside(omh, "git push"));
  const ended = { exitCode: 0, output: "", ms: 80 };
  const held = {
    kind: "refused",
    reason: expect.stringContaining("push in a separate command once that one has finished."),
  };

  /** A quest whose commit has passed, with an edit to commit next. OMH's own run passes. */
  async function edited(modules?: StartOptions["modules"]): Promise<Started> {
    const script = { exec: () => ({ exitCode: 0 }) };
    const omh = await questing({ script, ...(modules && { modules }) });
    await ran(omh, shell(omh, CHECK));
    await writeFile(join(omh.repo.path, "a.ts"), "export const broken = true;\n");
    return omh;
  }

  test("is refused while that runs, as is every other push of the step, and nothing else happens", async () => {
    await using omh = await edited();
    await omh.driver.emitToolBefore(beside(omh, "git commit -qam x"));

    for (const line of ["git push", "git push origin HEAD:release", "gh pr create --fill"]) {
      expect(await ran(omh, beside(omh, line))).toMatchObject(held);
    }
    expect(await rules(omh)).toEqual(["commit-first", "commit-first", "commit-first"]);
    expect(omh.driver.calls).toEqual([]);
    expect((await omh.ctx.runner.read("s1"))?.shippedTree).toBeUndefined();
  });

  test("is refused when that line runs the check first, with OMH's own modules", async () => {
    await using omh = await edited(MODULES);

    const committing = omh.driver.emitToolBefore(beside(omh, `${CHECK}; git commit -qam x`));
    expect(await push(omh)).toMatchObject(held);

    expect(await committing).toMatchObject({ kind: "allowed" });
  });

  test("is judged on the new commit once that has ended", async () => {
    await using omh = await edited();
    const commits = beside(omh, "git commit -qam x");
    await omh.driver.emitToolBefore(commits);
    expect(await push(omh)).toMatchObject(held);
    await omh.repo.git("commit", "-qam", "x");
    await omh.driver.emitToolAfter(commits, ended);

    expect(await push(omh)).toEqual(allowed);

    expect(execs(omh)).toHaveLength(1);
    expect((await shipRows(omh)).at(-1)).toMatchObject({ verdict: "ok", tree: await headOf(omh) });
  });

  test("runs in a later step as usual when that never ran", async () => {
    await using omh = await edited();
    await omh.driver.emitToolBefore(beside(omh, "git commit -qam x"));

    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
  });

  test("is refused, and again in one later step, when that moved to the background", async () => {
    await using omh = await edited();
    const commits = beside(omh, "git commit -qam x");
    await omh.driver.emitToolBefore(commits);
    await omh.driver.emitToolAfter(commits, { ...ended, exitCode: null });

    expect(await push(omh)).toMatchObject(held);
    expect(await ran(omh, shell(omh, "git push"))).toMatchObject(held);
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
  });

  test("is refused while a line that pushes first and then moves HEAD is still being judged", async () => {
    await using omh = await edited();
    const line = omh.driver.emitToolBefore(beside(omh, "git push && git checkout main"));

    expect(await ran(omh, beside(omh, "gh pr create --fill"))).toMatchObject(held);

    expect(await line).toEqual(allowed);
  });

  test("is judged as usual in the same step once that line was refused", async () => {
    await using omh = await edited();
    expect(await ran(omh, beside(omh, "git commit -qam x && git push"))).toMatchObject(held);

    expect(await push(omh)).toEqual(allowed);
  });

  test("is judged as usual when that is another session's, or another agent's", async () => {
    await using omh = await edited();
    await omh.driver.emitToolBefore(beside(omh, "git commit -qam x", { session: { id: "s2" } }));
    await omh.driver.emitToolBefore(beside(omh, "git commit -qam x", { agent: "build" }));

    expect(await push(omh)).toEqual(allowed);
  });
});

describe("a push that nothing has run the check for", () => {
  const push = (omh: Started) => ran(omh, shell(omh, "git push"));
  /** A quest with a commit nothing has checked. OMH's run of the check is `exec`. */
  const unchecked = (exec: NonNullable<FakeScripts["exec"]>, uncommitted = {}) =>
    questing({ script: { ask: () => ({ kind: "option", id: "push" }), exec } }, uncommitted);
  const write = (dir: string, file: string) => writeFile(join(dir, file), `${randomUUID()}\n`);
  const PASSES = { exitCode: 0 };

  test("waits while OMH runs it once, and goes out on its pass", async () => {
    await using omh = await unchecked(() => PASSES);
    const tree = await headOf(omh);

    expect(await push(omh)).toEqual(allowed);

    expect(omh.driver.calls.map((call) => call.method)).toEqual([
      "postNotice",
      "exec",
      "postNotice",
    ]);
    expect(notices(omh)).toEqual([
      runningCheck(CHECK, tree),
      checkPassed({ command: CHECK, tree }),
    ]);
    expect((await omh.rows()).slice(1)).toMatchObject([
      { kind: "receipt", by: "omh", exit: 0, tree, counted: true },
      { kind: "ship", verdict: "ok", tree },
    ]);
    expect((await omh.ctx.runner.read("s1"))?.shippedTree).toBe(tree);
  });

  test("is refused with the output when the check fails, and pushed again asks the user without a run", async () => {
    await using omh = await unchecked(() => ({ exitCode: 1, output: "(fail) adds\n1 fail\n" }));

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(
        /^OMH ran .+ OMH then asks them\..+\n\| \(fail\) adds\n\| 1 fail\n/s
      ),
    });
    expect(notices(omh)).toEqual([runningCheck(CHECK, await headOf(omh))]);
    expect(await push(omh)).toEqual(allowed);

    expect(execs(omh)).toHaveLength(1);
    expect(await shipRows(omh)).toMatchObject([
      { verdict: "refused", rule: "red" },
      {
        verdict: "confirmed",
        rule: "red",
        reason: expect.stringContaining("1 fail. Push anyway?"),
      },
    ]);
  });

  test("is refused when the check does not finish, and pushed again asks the user, saying so", async () => {
    await using omh = await unchecked((_, { timeoutMs }) => ({
      ms: timeoutMs + 1,
      output: "3 pass\n",
    }));

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(
        /, and it did not finish\..+ OMH then asks them\..+\n\| 3 pass\n/s
      ),
    });
    expect(await push(omh)).toEqual(allowed);

    expect(execs(omh)).toHaveLength(1);
    expect(await shipRows(omh)).toMatchObject([
      { verdict: "refused", rule: "red" },
      {
        verdict: "confirmed",
        rule: "red",
        reason: expect.stringMatching(/^The check did not finish on .+: 3 pass\. Push anyway\?$/),
      },
    ]);
  });

  test("asks the user in the same call when OMH may not run the check, and says that nothing checked it", async () => {
    await using omh = await unchecked(() => ({ refused: true }));

    expect(await push(omh)).toEqual(allowed);

    const { calls } = omh.driver;
    expect(calls.map((call) => call.method)).toEqual(["postNotice", "exec", "postNotice", "ask"]);
    expect(calls[2]?.args[1]).toEqual(uncheckedPush(CHECK));
    expect((await omh.rows()).slice(1)).toMatchObject([
      { kind: "ship", verdict: "confirmed", rule: "no-receipt" },
    ]);
  });

  test.each([
    ["passed", { exitCode: 0 }, 0],
    ["failed", { exitCode: 1, output: "1 fail\n" }, 1],
  ])(
    "gets no word that nothing checked it, when the Conductor's own run %s while OMH's was refused",
    async (_, result, questions) => {
      await using omh = await unchecked(async () => {
        await ran(omh, shell(omh, CHECK), result);
        return { refused: true };
      });

      expect(await push(omh)).toEqual(allowed);

      expect(omh.driver.calls.filter((call) => call.method === "postNotice")).toHaveLength(1);
      expect(asked(omh)).toHaveLength(questions);
    }
  );

  test("that OMH may not run goes out unasked once the Conductor's own run passed", async () => {
    await using omh = await unchecked(() => ({ refused: true }));
    omh.driver.script.ask = () => ({ kind: "option", id: "cancel" });
    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("They chose not to push."),
    });
    await ran(omh, shell(omh, CHECK));

    expect(await push(omh)).toEqual(allowed);
    expect(asked(omh)).toHaveLength(1);
    expect(execs(omh)).toHaveLength(1);
  });

  test("is judged as the same push when it comes back behind env", async () => {
    await using omh = await unchecked(() => ({ exitCode: 1, output: "1 fail\n" }));

    expect(await push(omh)).toMatchObject({ kind: "refused" });
    expect(await ran(omh, shell(omh, "env -u A git push"))).toEqual(allowed);

    expect(await shipRows(omh)).toMatchObject([
      { verdict: "refused", rule: "red" },
      { verdict: "confirmed", reason: expect.stringContaining("1 fail. Push anyway?") },
    ]);
  });

  test("asks about the user's earlier file in the same call, once the check has passed", async () => {
    await using omh = await unchecked(() => PASSES, { "notes.md": "mine\n" });

    expect(await push(omh)).toEqual(allowed);

    expect(steps(omh.driver)).toEqual(["exec", "ask"]);
    expect(await shipRows(omh)).toMatchObject([
      { verdict: "confirmed", rule: "uncommitted", reason: expect.stringContaining("notes.md") },
    ]);
  });

  test("is refused over a file the passing check wrote, and pushed again asks without a run", async () => {
    await using omh = await unchecked(async (_, { cwd }) => {
      await write(cwd, "coverage.xml");
      return PASSES;
    });

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(" leaves out coverage.xml."),
    });
    // The pass speaks for the tree that the run left, and not for the commit.
    const left = treeIn(await treeHash(omh.repo.path)) ?? "";
    expect(left).not.toBe(await headOf(omh));
    expect(notices(omh).at(-1)).toEqual(checkPassed({ command: CHECK, tree: left }));
    expect(asked(omh)).toEqual([]);
    expect(await push(omh)).toEqual(allowed);

    expect(execs(omh)).toHaveLength(1);
    expect(await rules(omh)).toEqual(["uncommitted", "uncommitted"]);
  });

  test("is refused over the quest's own file before any run, and runs the check when pushed again", async () => {
    await using omh = await unchecked(() => PASSES);
    await write(omh.repo.path, "b.ts");

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(" leaves out b.ts."),
    });
    expect(omh.driver.calls).toEqual([]);
    expect(await push(omh)).toEqual(allowed);

    expect(steps(omh.driver)).toEqual(["exec", "ask"]);
  });

  test("is refused when the host drops the call during the run, which records nothing", async () => {
    const running = Promise.withResolvers<void>();
    await using omh = await unchecked(() => {
      running.resolve();
      return new Promise<never>(() => {});
    });
    const call = new AbortController();

    const outcome = omh.driver.emitToolBefore(shell(omh, "git push"), call.signal);
    await running.promise;
    call.abort();

    expect(await outcome).toMatchObject({ kind: "refused" });
    expect(await rules(omh)).toEqual(["no-receipt"]);
    expect((await omh.ctx.runner.read("s1"))?.receipts).toEqual([]);
    expect(notices(omh)).toEqual([runningCheck(CHECK, await headOf(omh))]);

    omh.driver.script.exec = () => PASSES;
    expect(await push(omh)).toEqual(allowed);
  });

  test("is judged on the commit that HEAD names after the run", async () => {
    await using omh = await questing();
    omh.driver.script.exec = async (_, { cwd }) => {
      await commit(omh, "b.ts");
      await write(cwd, "c.ts");
      return PASSES;
    };

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(" leaves out c.ts."),
    });
    expect(await shipRows(omh)).toMatchObject([{ tree: await headOf(omh) }]);
  });

  test("runs the check once, and is refused as unchecked when a commit lands right after that run", async () => {
    await using omh = await unchecked(() => PASSES);
    const { trace } = omh.ctx;
    const append = trace.append.bind(trace);
    trace.append = async (row) => {
      const written = await append(row);
      if (row.kind === "receipt" && execs(omh).length === 1) await commit(omh, "b.ts");
      return written;
    };

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("has no passing check. Run `bun run check` on it"),
    });
    expect(execs(omh)).toHaveLength(1);
    expect(await shipRows(omh)).toMatchObject([{ rule: "no-receipt", tree: await headOf(omh) }]);
  });

  test("shares the run with a PR command sent beside it", async () => {
    await using omh = await questing();
    const waiting = bothWaiting(omh);
    omh.driver.script.exec = () => waiting.then(() => PASSES);

    const both = [shell(omh, "git push"), shell(omh, "gh pr create --fill")];
    const outcomes = await Promise.all(both.map((call) => omh.driver.emitToolBefore(call)));

    expect(outcomes).toEqual([allowed, allowed]);
    expect(execs(omh)).toHaveLength(1);
    const tree = await headOf(omh);
    const opening = runningCheck(CHECK, tree);
    expect(notices(omh)).toEqual([opening, opening, checkPassed({ command: CHECK, tree })]);
  });
});

describe("a push beside files that were uncommitted before the quest", () => {
  const yes = answers({ kind: "option", id: "push" });
  const no = answers({ kind: "option", id: "cancel" });
  const question = (files: string) =>
    `The check passed with changes that this commit leaves out and that were there before this quest: ${files}. Push anyway?`;

  /** The Conductor writes `files`, runs the check and commits only `added`. */
  async function work(omh: Started, files: string[], added = files): Promise<void> {
    for (const file of files) await writeFile(join(omh.repo.path, file), "export {};\n");
    await ran(omh, shell(omh, CHECK));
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

      They chose not to push. Settle it with them before you push again."
      ,
      }
    `);
    expect(await shipRows(omh)).toMatchObject([{ verdict: "declined", rule: "uncommitted" }]);
  });

  test("is refused, with no question, while a file the quest made is left out too", async () => {
    await using omh = await questing(yes, { "notes.md": "mine\n" });
    await work(omh, ["b.ts", "c.ts"], ["b.ts"]);

    expect(await ran(omh, shell(omh, "git push"))).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(" leaves out c.ts."),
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

  test("is refused over a forgotten file, though it was refused before for its failing check", async () => {
    await using omh = await questing({ script: { ...yes.script, exec: () => ({ exitCode: 1 }) } });
    await ran(omh, shell(omh, "git push"));
    await writeFile(join(omh.repo.path, "c.ts"), "export {};\n");
    await ran(omh, shell(omh, CHECK));

    expect(await ran(omh, shell(omh, "git push"))).toMatchObject({ kind: "refused" });
    expect(await rules(omh)).toEqual(["red", "uncommitted"]);
    expect(asked(omh)).toEqual([]);
  });

  test("is asked about the second time, when each failing run rewrites a report git does not ignore", async () => {
    await using omh = await questing(yes, { "notes.md": "mine\n" });
    await work(omh, ["b.ts"]);
    const check = async (report: string) => {
      const call = shell(omh, CHECK);
      await omh.driver.emitToolBefore(call);
      await writeFile(join(omh.repo.path, "junit.xml"), report);
      await omh.driver.emitToolAfter(call, { exitCode: 1, output: "2 fail\n", ms: 1 });
    };

    await check("run 1\n");
    expect(await ran(omh, shell(omh, "git push"))).toMatchObject({ kind: "refused" });
    await check("run 2\n");
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    expect(await rules(omh)).toEqual(["uncommitted", "red"]);
  });

  test("is refused over the next quest's files too, on a commit this one was refused for", async () => {
    await using omh = await questing(yes);
    await work(omh, ["b.ts", "c.ts"], ["b.ts"]);
    await ran(omh, shell(omh, "git push"));

    await omh.driver.emitUserPrompt(userPrompt("Plan the next change", { agent: AGENT.plan }));
    await writeFile(join(omh.repo.path, "d.ts"), "export {};\n");
    await ran(omh, shell(omh, CHECK));
    expect(await ran(omh, shell(omh, "git push"))).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("leaves out d.ts."),
    });
    expect((await shipRows(omh)).map((row) => row.quest)).toEqual([1, 2]);
    expect(asked(omh)).toEqual([]);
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
        title: "a push needs your answer",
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
    const { omh } = await pushRed({
      script: { ask: () => ({ kind: "option", id: "push" }), exec: () => ({ exitCode: 1 }) },
    });
    await using _ = omh;

    expect(await ran(omh, shell(omh, "gh pr create --fill"))).toEqual(allowed);
    expect(asked(omh)).toHaveLength(1);
    expect(await verdicts(omh)).toEqual(["confirmed", "ok"]);

    await commit(omh, "b.ts");
    await ran(omh, shell(omh, "git push"));
    expect((await shipRows(omh)).at(-1)).toMatchObject({ verdict: "refused", rule: "red" });
  });

  test("then opened as a PR asks nothing more, though the tree has moved and the prompt asked for more work", async () => {
    await using omh = await questing({
      parts: wire,
      script: { ask: () => ({ kind: "option", id: "push" }), exec: () => ({ exitCode: 0 }) },
    });
    await commit(omh, "b.ts");
    await omh.driver.emitIdle(conductorIdle());
    await omh.driver.emitUserPrompt(userPrompt("Drop b.ts, open a PR, then fix the docs"));
    await commit(omh, "c.ts");
    await ran(omh, shell(omh, CHECK), { exitCode: 1 });
    expect(await ran(omh, shell(omh, "git push"))).toEqual(allowed);
    await writeFile(join(omh.repo.path, "server.log"), "a line\n");

    expect(await ran(omh, shell(omh, "gh pr create --fill"))).toEqual(allowed);

    expect(asked(omh)).toHaveLength(1);
    expect(await verdicts(omh)).toEqual(["confirmed", "ok"]);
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
    ["no", { kind: "option", id: "cancel" }, "declined", "They chose not to push."],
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
      "OMH asked the user: Which command checks this project? OMH runs it at the repo's root before each push, and keeps your answer for this repo. Type it, or pick one.

      They chose not to push. Settle it with them before you push again."
      ,
      }
    `);
    expect(await rules(omh)).toEqual(["no-check"]);
  });

  test("in a session with no quest, writes no row", async () => {
    await using omh = await startOnFake({
      modules: [shipGuard, receipts],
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

describe("a push in a project whose check nothing names", () => {
  const push = (omh: Started) => ran(omh, shell(omh, "git push"));
  const typed = (text: string): Answer => ({ kind: "text", text });
  const picked = (id: string): Answer => ({ kind: "option", id });
  const blocking = { path: "b.ts", line: 4, severity: "blocking", why: "Loses a row." } as const;
  const finds = (...defects: (typeof blocking)[]) => ({
    createHelper: () => ({ submits: [{ defects }] }),
  });

  /** A quest with one commit to push, and no check but the one that the user's answers name. */
  async function unnamed(
    replies: Answer[],
    { script = {}, critic = false }: { script?: FakeScripts; critic?: boolean } = {}
  ): Promise<Started> {
    const omh = await questing({
      options: { flags: { critic } },
      script: {
        exec: () => ({ exitCode: 0 }),
        ask: () => replies.shift() ?? { kind: "dismissed" },
        ...script,
      },
    });
    await commit(omh, "b.ts");
    return omh;
  }

  /** The commands that OMH ran. */
  const commands = (omh: Started) =>
    omh.driver.calls.flatMap((call) => (call.method === "exec" ? [call.args[0]] : []));
  /** What the user saw and was asked, and what ran, in order. */
  const felt = (omh: Started) =>
    omh.driver.calls.map((call) => {
      if (call.method === "postNotice") {
        return call.args[1].label.replace(/\b[0-9a-f]{7}\b/, "<tree>");
      }
      return call.method === "ask" ? `ask: ${call.args[1].title}` : call.method;
    });
  const ASKS = "ask: a push needs this project's check";
  const nextQuest = async (omh: Started, file: string) => {
    await omh.driver.emitUserPrompt(userPrompt("Now the next change", { agent: AGENT.plan }));
    await commit(omh, file);
  };

  test("asks once, runs the command the user names, and goes by it from then on", async () => {
    await using omh = await unnamed([typed("npm test")]);

    expect(await push(omh)).toEqual(allowed);
    expect(felt(omh)).toEqual([
      ASKS,
      "OMH ▸ this repo's check is now npm test",
      "OMH ▸ running npm test on <tree> before the push",
      "exec",
      "OMH ✓ npm test passed on <tree>",
    ]);
    await nextQuest(omh, "c.ts");
    expect(await push(omh)).toEqual(allowed);
    await commit(omh, "d.ts");
    await ran(omh, shell(omh, "npm test"));
    expect(await push(omh)).toEqual(allowed);

    expect(asked(omh)).toHaveLength(1);
    expect(execs(omh)).toHaveLength(2);
    expect((await omh.rows()).filter((row) => row.kind === "receipt")).toMatchObject([
      { by: "omh", command: "npm test", exit: 0 },
      { by: "omh", command: "npm test", exit: 0 },
      { by: "agent", command: "npm test", exit: 0 },
    ]);
    expect((await shipRows(omh)).map(({ verdict, rule }) => [verdict, rule])).toEqual([
      ["ok", undefined],
      ["ok", undefined],
      ["ok", undefined],
    ]);
  });

  test("is asked about in no later session of the repo, nor in one of another worktree", async () => {
    await using omh = await unnamed([typed("npm test")]);
    expect(await push(omh)).toEqual(allowed);
    await using other = await linkedWorktree(omh.repo);
    for (const [id, repo] of [
      ["s2", omh.repo],
      ["s3", other],
    ] as const) {
      const { host, driver } = createFakeHost({ exec: () => ({ exitCode: 0 }) });
      const input = { directory: repo.path, options: { flags: { critic: false } } };
      const stop = await start(host, input, [shipGuard, receipts]);
      const session = { id };
      await driver.emitUserPrompt(userPrompt("Push the branch", { session }));
      await commit({ repo }, `${id}.ts`);
      const call = shell({ repo }, "git push", { session });
      expect(await driver.emitToolBefore(call)).toEqual(allowed);
      expect(steps(driver)).toEqual(["exec"]);
      await stop();
    }
  });

  test("goes to its review, and later ones ask nothing, once the user says that it has none", async () => {
    await using omh = await unnamed([picked("none")], { critic: true, script: finds() });

    expect(await push(omh)).toEqual(allowed);
    expect(felt(omh)).toEqual([
      ASKS,
      `OMH ▸ no check in this repo from now on: your answer is in ${keptFile(omh.ctx.dir)}`,
      "OMH ▸ Professor Snape (Critic) is reading <tree> before the push",
      "createHelper",
      "OMH ✓ Professor Snape (Critic) read <tree> and found nothing that blocks it",
    ]);
    const before = felt(omh).length;
    await commit(omh, "c.ts");
    expect(await push(omh)).toEqual(allowed);

    expect(felt(omh).slice(before)).toEqual([]);
    expect(await shipRows(omh)).toMatchObject([
      { verdict: "ok", rule: "no-check" },
      { verdict: "ok", rule: "no-check" },
    ]);
    expect(report(await omh.rows()).commits).toEqual({
      sent: 2,
      checked: 0,
      allowed: 2,
      unexplained: 0,
    });
  });

  test("goes out once on the user's word, and the next one asks again", async () => {
    await using omh = await unnamed([picked("push"), picked("push")]);

    expect(await push(omh)).toEqual(allowed);
    expect(await ran(omh, shell(omh, "gh pr create --fill"))).toEqual(allowed);
    expect(asked(omh)).toHaveLength(1);
    await commit(omh, "c.ts");
    expect(await push(omh)).toEqual(allowed);

    expect(asked(omh)).toHaveLength(2);
    expect(execs(omh)).toEqual([]);
    expect(await shipRows(omh)).toMatchObject([
      { verdict: "confirmed", rule: "no-check" },
      { verdict: "ok" },
      { verdict: "confirmed", rule: "no-check" },
    ]);
  });

  test.each(["none", "push"])(
    "is still refused over a blocking defect when the user picks %p",
    async (id) => {
      await using omh = await unnamed([picked(id)], { critic: true, script: finds(blocking) });

      expect(await push(omh)).toMatchObject({
        kind: "refused",
        reason: expect.stringContaining("b.ts:4 Loses a row."),
      });
      expect(felt(omh).at(-1)).toBe("createHelper");
      expect(asked(omh)).toHaveLength(1);
      expect(await rules(omh)).toEqual(["review"]);
    }
  );

  test("has one question for a push and the PR beside it", async () => {
    const answer = Promise.withResolvers<Answer>();
    const opened = Promise.withResolvers<void>();
    await using omh = await unnamed([], {
      script: {
        ask: () => {
          opened.resolve();
          return answer.promise;
        },
      },
    });
    const both = ["git push", "gh pr create --fill"].map((line) => ran(omh, shell(omh, line)));
    await opened.promise;
    answer.resolve(typed("npm test"));

    expect(await Promise.all(both)).toEqual([allowed, allowed]);
    expect(asked(omh)).toHaveLength(1);
  });

  test("is refused with what the user typed when OMH can't take it twice", async () => {
    await using omh = await unnamed([typed("npm test || true"), typed("npm test; true")]);

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining('They answered: "npm test; true".'),
    });
    expect(await shipRows(omh)).toMatchObject([{ verdict: "declined", rule: "no-check" }]);
    expect(commands(omh)).toEqual([]);
  });

  test("is the user's to judge when the host doesn't let OMH run the command they named, which is kept", async () => {
    await using omh = await unnamed([typed("npm test"), picked("cancel")], {
      script: { exec: () => ({ refused: true }) },
    });

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(/not allowed to run `npm test`.*Push unverified\?/),
    });
    expect(felt(omh)).toEqual([
      ASKS,
      "OMH ▸ this repo's check is now npm test",
      "OMH ▸ running npm test on <tree> before the push",
      "exec",
      "OMH ! not allowed to run npm test before the push",
      "ask: a push needs your answer",
    ]);
    expect(await readKept(omh.ctx.dir)).toBe("npm test");
  });

  test("names the file that keeps the command when it fails, as a wrong one does", async () => {
    await using omh = await unnamed([typed("fix it first")], {
      script: { exec: () => ({ exitCode: 127, output: "sh: fix: command not found\n" }) },
    });

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(`\`${keptFile(omh.ctx.dir)}\``),
    });
    expect(await readKept(omh.ctx.dir)).toBe("fix it first");
    expect(await rules(omh)).toEqual(["red"]);

    await rm(keptFile(omh.ctx.dir));
    await push(omh);
    expect(asked(omh)).toHaveLength(2);
  });

  test.each([
    ["the user names another", 1, (omh: Started) => rm(keptFile(omh.ctx.dir))],
    ["they edit their answer", 0, (omh: Started) => keepCheck(omh.ctx.dir, "npm test", 0)],
    [
      "an AGENTS.md that git ignores names another",
      0,
      async ({ repo }: Started) => {
        await writeFile(join(repo.path, ".git/info/exclude"), "AGENTS.md\n");
        await writeFile(join(repo.path, "AGENTS.md"), "## Checks\n\n`npm test`\n");
      },
    ],
  ])("goes by no run of an earlier check once %s", async (_, questions, change) => {
    await using omh = await unnamed([typed("npm test")]);
    await keepCheck(omh.ctx.dir, "make", 0);
    await ran(omh, shell(omh, "make"));
    await change(omh);

    expect(await push(omh)).toEqual(allowed);

    expect(asked(omh)).toHaveLength(questions);
    expect(commands(omh)).toEqual(["npm test"]);
  });

  test("goes by no run of an earlier check, a pass or a red, once the user says that there is none", async () => {
    for (const exitCode of [0, 1]) {
      await using omh = await unnamed([]);
      await keepCheck(omh.ctx.dir, "make", 0);
      await ran(omh, shell(omh, "make"), { exitCode });
      await keepCheck(omh.ctx.dir, null, 0);

      expect(await push(omh)).toEqual(allowed);
      expect(await shipRows(omh)).toMatchObject([{ verdict: "ok", rule: "no-check" }]);
    }
  });

  test("from another repo is asked about, though this one has no check", async () => {
    await using omh = await unnamed([picked("cancel")]);
    await using outside = await gitRepo();
    await outside.git("commit", "-q", "--allow-empty", "-m", "outside");
    await keepCheck(omh.ctx.dir, null, 0);

    expect(await ran(omh, shell(omh, "git push", { cwd: outside.path }))).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("OMH checks only"),
    });
    expect(await rules(omh)).toEqual(["elsewhere"]);
    expect(await push(omh)).toEqual(allowed);
  });

  test("from another worktree is refused and then asked about, though this project has no check and its commit was red here", async () => {
    await using omh = await unnamed([picked("cancel")]);
    await keepCheck(omh.ctx.dir, "make", 0);
    await ran(omh, shell(omh, "make"), { exitCode: 1 });
    await keepCheck(omh.ctx.dir, null, 0);
    await using other = await linkedWorktree(omh.repo, "--detach");

    for (const questions of [0, 1]) {
      const refused = await ran(omh, shell({ repo: other }, "git push origin HEAD"));
      expect(refused).toMatchObject({ kind: "refused" });
      expect(asked(omh)).toHaveLength(questions);
    }
    expect(await rules(omh)).toEqual(["elsewhere", "elsewhere"]);
  });

  test("that is refused anyway is refused first, with no question", async () => {
    await using omh = await unnamed([picked("push")]);
    await omh.repo.git("switch", "-qc", "other");
    await commit(omh, "other.ts");
    await omh.repo.git("switch", "-q", "-");

    for (const line of ["git commit -am x && git push", "git push origin other"]) {
      expect(await ran(omh, shell(omh, line))).toMatchObject({ kind: "refused" });
    }
    expect(await rules(omh)).toEqual(["commit-first", "other-commit"]);
    expect(asked(omh)).toEqual([]);
  });
});

describe("the Critic's review before a push", () => {
  const push = (omh: Started) => ran(omh, shell(omh, "git push"));
  const PASSES = { exitCode: 0 };
  const blocking = { path: "c0.ts", line: 4, severity: "blocking", why: "Loses a row." } as const;
  const missed = { path: "c2.ts", line: 7, severity: "blocking", why: "Loses it too." } as const;
  const minor = { path: "c1.ts", line: 9, severity: "minor", why: "Names the old flag." } as const;
  const found = (...defects: (typeof blocking | typeof missed | typeof minor)[]) => ({
    createHelper: () => ({ submits: [{ defects }] }),
  });

  /** Commits a change of `files` files, one line in each. */
  async function change(omh: Started, files = 4): Promise<void> {
    for (let i = 0; i < files; i++) {
      await writeFile(join(omh.repo.path, `c${i}.ts`), `// ${randomUUID()}\n`);
      await omh.repo.git("add", `c${i}.ts`);
    }
    await omh.repo.git("commit", "-qm", "change");
  }

  /** The remote's `branch` holds what `HEAD` does, as after a push. */
  const publish = (omh: Started, branch: string) =>
    omh.repo.git("update-ref", `refs/remotes/origin/${branch}`, "HEAD");

  /**
   * A quest with the Critic on, whose check passes and whose user says yes to a push. It starts on
   * a commit the remote has.
   */
  async function critical(
    script: FakeScripts = found(),
    uncommitted: Record<string, string> = {},
    options: object = {},
    start: StartOptions = {}
  ): Promise<Started> {
    const omh = await questing(
      {
        ...start,
        options: { check: CHECK, flags: { critic: true }, ...options },
        script: { exec: () => PASSES, ask: () => ({ kind: "option", id: "push" }), ...script },
      },
      uncommitted
    );
    await publish(omh, "main");
    return omh;
  }

  /** The same, with a change of 4 files committed. */
  async function changed(...quest: Parameters<typeof critical>): Promise<Started> {
    const omh = await critical(...quest);
    await change(omh);
    return omh;
  }

  /** The same, with that change refused over `blocking`, and another one committed since. */
  async function fixed(script: FakeScripts = found(), options: object = {}): Promise<Started> {
    const omh = await changed(found(blocking), {}, options);
    expect(await push(omh)).toMatchObject({ kind: "refused" });
    Object.assign(omh.driver.script, script);
    await change(omh);
    return omh;
  }

  const helpers = (omh: Started) =>
    omh.driver.calls.flatMap((call) => (call.method === "createHelper" ? [call.args[0]] : []));
  const passed = (tree: string) => checkPassed({ command: CHECK, tree });
  const clean = (tree: string) =>
    reviewNotice({ tree, verdict: "ship", defects: [] }, undefined) as Notice;
  /** What a held push posted, its ends sorted by label: the check and the review end in any order. */
  const held = ([opening, ...ends]: Notice[]) => [
    opening,
    ...ends.sort((a, b) => (a.label < b.label ? -1 : 1)),
  ];
  const reviews = async (omh: Started) => (await omh.ctx.runner.read("s1"))?.reviews;
  const questions = (omh: Started) =>
    asked(omh).map((call) => (call.method === "ask" ? call.args[1].text : ""));

  test("comes once, at the quest's first push, also of one line in one file", async () => {
    await using omh = await critical();
    await change(omh, 1);
    const tree = await headOf(omh);

    expect(await push(omh)).toEqual(allowed);

    expect(helpers(omh)).toHaveLength(1);
    expect(helpers(omh)[0]?.prompt).toContain("\n1 file, +1 -0\n");
    expect(held(notices(omh))).toEqual([reviewing(tree, CHECK), clean(tree), passed(tree)]);
    expect(await reviews(omh)).toEqual([{ tree, verdict: "ship", defects: [] }]);
    expect((await omh.rows()).filter((row) => row.kind === "review")).toMatchObject([
      { verdict: "ship", blocking: 0, minor: 0 },
    ]);
    await change(omh);
    expect(await push(omh)).toEqual(allowed);
    expect(helpers(omh)).toHaveLength(1);
  });

  test("comes neither for a push that publishes no change, nor with the flag off", async () => {
    await using published = await changed();
    await publish(published, "feat");
    await published.repo.git("commit", "-q", "--allow-empty", "-m", "empty");
    expect(await push(published)).toEqual(allowed);
    expect(helpers(published)).toEqual([]);

    await using off = await changed(found(), {}, { flags: { critic: false } });
    expect(await push(off)).toEqual(allowed);
    expect(helpers(off)).toEqual([]);
  });

  test("fails, and the push goes by the check, when git cannot show the change", async () => {
    await using omh = await changed();
    const published = await omh.repo.git("rev-parse", "refs/remotes/origin/main^{tree}");
    const [, dir = "", object = ""] = /^(..)(\w+)/.exec(published) ?? [];
    await rm(join(omh.repo.path, ".git", "objects", dir, object));

    expect(await push(omh)).toEqual(allowed);

    expect(helpers(omh)).toEqual([]);
    expect(await reviews(omh)).toMatchObject([{ verdict: "error" }]);
    expect(held(notices(omh))).toMatchObject([
      {},
      { label: expect.stringMatching(/^OMH ! no review of /) },
      passed(await headOf(omh)),
    ]);
  });

  test("runs beside OMH's run of the check: each has started before the other ends", async () => {
    const checking = Promise.withResolvers<void>();
    const reading = Promise.withResolvers<void>();
    await using omh = await changed({
      exec: async () => {
        checking.resolve();
        await reading.promise;
        return PASSES;
      },
      createHelper: async () => {
        reading.resolve();
        await checking.promise;
        return { submits: [{ defects: [] }] };
      },
    });

    expect(await push(omh)).toEqual(allowed);
  });

  test("comes alone for a commit that has its pass, and is announced as such", async () => {
    await using omh = await changed();
    await ran(omh, shell(omh, CHECK));

    expect(await push(omh)).toEqual(allowed);

    expect(execs(omh)).toEqual([]);
    const tree = await headOf(omh);
    expect(notices(omh)).toEqual([reviewing(tree, undefined), clean(tree)]);
  });

  test("with a blocking defect refuses the push once, then asks about the same commit", async () => {
    await using omh = await changed(found(minor, blocking));

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(/- c0\.ts:4 Loses a row\.\n\n.*, then push again\.$/),
    });
    expect(held(notices(omh))).toMatchObject([
      {},
      passed(await headOf(omh)),
      { text: expect.stringContaining("- c1.ts:9 Names the old flag.") },
    ]);
    expect(asked(omh)).toEqual([]);
    expect(await push(omh)).toEqual(allowed);

    expect(questions(omh)).toEqual([expect.stringMatching(/c0\.ts:4 .* Push anyway\?$/)]);
    expect(helpers(omh)).toHaveLength(1);
    expect(notices(omh)).toHaveLength(3);
    expect(await shipRows(omh)).toMatchObject([
      { verdict: "refused", rule: "review", reason: expect.stringContaining("c0.ts:4") },
      { verdict: "confirmed", rule: "review" },
    ]);
  });

  test("comes again for the commit after a refusal, beside the check, and lets it out", async () => {
    await using omh = await fixed(found(minor));
    const tree = await headOf(omh);

    const before = notices(omh).length;
    expect(await push(omh)).toEqual(allowed);

    expect(helpers(omh)[1]?.prompt).toContain("\n- c0.ts:4 Loses a row.\n");
    expect(held(notices(omh).slice(before))).toMatchObject([
      reviewing(tree, CHECK),
      { text: expect.stringContaining("- c1.ts:9 Names the old flag.") },
      passed(tree),
    ]);
    expect(await reviews(omh)).toMatchObject([{ verdict: "fix" }, { tree, verdict: "ship" }]);
    expect(await verdicts(omh)).toEqual(["refused", "ok"]);
    await change(omh);
    expect(await push(omh)).toEqual(allowed);
    expect(helpers(omh)).toHaveLength(2);
    expect(asked(omh)).toEqual([]);
  });

  test("refuses a quest twice at most: the commit after that goes out on the check alone", async () => {
    await using omh = await fixed(found(missed));

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(/- c2\.ts:7 Loses it too\.\n\n.* nothing reviewed it\.$/),
    });
    await change(omh);
    expect(await push(omh)).toEqual(allowed);

    expect(helpers(omh)).toHaveLength(2);
    expect(execs(omh)).toHaveLength(3);
    expect(asked(omh)).toEqual([]);
    expect(await verdicts(omh)).toEqual(["refused", "refused", "ok"]);
  });

  test("never comes twice for one commit: each refused one, pushed again, is a question", async () => {
    const script = { ...found(missed), ask: () => ({ kind: "option", id: "cancel" }) as const };
    await using omh = await fixed(script, { review: { maxPerQuest: 3 } });
    await push(omh);

    await push(omh);
    await omh.repo.git("reset", "-q", "--hard", "HEAD~1");
    await push(omh);

    expect(questions(omh)).toEqual([
      expect.stringMatching(/c2\.ts:7 .* Push anyway\?$/),
      expect.stringMatching(/c0\.ts:4 .* Push anyway\?$/),
    ]);
    expect(helpers(omh)).toHaveLength(2);
    // The user's no settles nothing, so the next commit is reviewed.
    await change(omh);
    await push(omh);
    expect(helpers(omh)).toHaveLength(3);
  });

  test.each([
    { and: "it goes out", exitCode: 0 },
    { and: "the remote rejects it", exitCode: 1 },
  ])(
    "comes for no later commit once the user says yes to a refused one, and $and",
    async ({ exitCode }) => {
      await using omh = await changed(found(blocking));
      await push(omh);
      expect(await ran(omh, shell(omh, "git push"), { exitCode })).toEqual(allowed);

      for (const _ of ["the next commit", "the one after it"]) {
        await change(omh);
        expect(await push(omh)).toEqual(allowed);
      }

      expect(helpers(omh)).toHaveLength(1);
      expect(asked(omh)).toHaveLength(1);
      expect(await verdicts(omh)).toEqual(["refused", "confirmed", "ok", "ok"]);
    }
  );

  test("of a push asked for at `ready` keeps the fix in that quest, with its ask, its defects and its cap", async () => {
    await using omh = await changed(found(blocking));
    await omh.driver.emitIdle(conductorIdle());
    await omh.driver.emitUserPrompt(userPrompt("Looks good, push it"));
    const edit = shell(omh, "", { tool: "edit", kind: "edit", paths: ["c0.ts"] });

    for (const _ of ["the first commit", "its fix"]) {
      expect(await push(omh)).toMatchObject({ kind: "refused" });
      await omh.driver.emitToolAfter(edit, { exitCode: null, output: "", ms: null });
      await change(omh);
    }
    expect(await push(omh)).toEqual(allowed);

    expect(helpers(omh)).toHaveLength(2);
    const brief = helpers(omh)[1]?.prompt;
    expect(brief).toContain("\n- c0.ts:4 Loses a row.\n");
    expect(brief).toContain("<ask>\nPush the branch\n</ask>");
    expect(brief).toContain("<follow-up>\nLooks good, push it\n</follow-up>");
    expect(await omh.ctx.runner.read("s1")).toMatchObject({ quest: 1, outcome: "shipped" });
  });

  /** A quest at `ready` with its change committed, on OMH's own runner parts, and `prompt` after it. */
  async function atReady(prompt: string): Promise<Started> {
    const omh = await changed(found(), {}, {}, { parts: wire });
    await omh.driver.emitIdle(conductorIdle());
    expect(await omh.ctx.runner.read("s1")).toMatchObject({ quest: 1, node: "ready" });
    await omh.driver.emitUserPrompt(userPrompt(prompt));
    return omh;
  }

  test.each(["the Conductor's edit tool", "a script", "a subagent"])(
    "comes again for work that %s did after the quest's push, with the prompt that asked for both",
    async (by) => {
      const both = "Push it, then fix the docs and push that too";
      await using omh = await atReady(both);
      expect(await push(omh)).toEqual(allowed);
      await publish(omh, "feat");
      await writeFile(join(omh.repo.path, "docs.md"), "fixed\n");
      const edit = { tool: "edit", kind: "edit" as const, paths: ["docs.md"] };
      const below = { agent: "mine", session: { id: "s2", parentID: "s1" } };
      if (by === "the Conductor's edit tool") await ran(omh, shell(omh, "", edit));
      if (by === "a subagent") await ran(omh, shell(omh, "", { ...edit, ...below }));
      await omh.repo.git("add", "-A");
      await omh.repo.git("commit", "-qm", "docs");

      expect(await push(omh)).toEqual(allowed);

      expect(helpers(omh)).toHaveLength(2);
      const brief = helpers(omh)[1]?.prompt;
      expect(brief).toContain(`<ask>\n${both}\n</ask>`);
      expect(brief).toContain("- added docs.md (+1 -0)\n1 file, +1 -0\n");
      const quests = (await shipRows(omh)).map(({ quest, verdict }) => [quest, verdict]);
      expect(quests).toEqual([
        [1, "ok"],
        [2, "ok"],
      ]);
    }
  );

  test("of a rebase asked for at `ready` stays in the quest, with the ask that the work came from", async () => {
    await using omh = await atReady("Rebase it and push");
    await writeFile(join(omh.repo.path, "by-others.ts"), "merged\n");
    await omh.repo.git("add", "-A");
    await omh.repo.git("commit", "-qm", "what others merged");

    expect(await push(omh)).toEqual(allowed);

    expect(helpers(omh)).toHaveLength(1);
    expect(helpers(omh)[0]?.prompt).toContain("<ask>\nPush the branch\n</ask>");
    expect(await omh.ctx.runner.read("s1")).toMatchObject({ quest: 1, node: "done" });
  });

  test("comes as often as `review.maxPerQuest` says, also after a refusal", async () => {
    await using once = await fixed(found(missed), { review: { maxPerQuest: 1 } });
    expect(await push(once)).toEqual(allowed);
    expect(helpers(once)).toHaveLength(1);
    expect(execs(once)).toHaveLength(2);
    expect(asked(once)).toEqual([]);

    await using never = await changed(found(blocking), {}, { review: { maxPerQuest: 0 } });
    expect(await push(never)).toEqual(allowed);
    expect(helpers(never)).toEqual([]);
  });

  test("with minor defects lets the push out, and posts them before it runs", async () => {
    await using omh = await changed(found(minor));

    expect(await push(omh)).toEqual(allowed);

    expect(held(notices(omh))).toMatchObject([
      {},
      { text: expect.stringContaining("- c1.ts:9 Names the old flag.") },
      passed(await headOf(omh)),
    ]);
    expect(notices(omh).some((notice) => notice.quiet)).toBe(false);
  });

  test("that never comes back lets the push out on the check, says so, and is not tried again", async () => {
    await using omh = await changed({ createHelper: () => ({ ms: 360_001 }) });

    expect(await push(omh)).toEqual(allowed);

    expect(held(notices(omh))).toMatchObject([
      {},
      { text: expect.stringContaining("ran past") },
      passed(await headOf(omh)),
    ]);
    expect(await reviews(omh)).toMatchObject([{ verdict: "error" }]);
    await change(omh);
    expect(await push(omh)).toEqual(allowed);
    expect(helpers(omh)).toHaveLength(1);
  });

  test("comes also when OMH may not run the check, and a blocking defect goes before the question", async () => {
    await using omh = await changed({ ...found(blocking), exec: () => ({ refused: true }) });

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(/^OMH: the Critic read .*c0\.ts:4/s),
    });
    expect(questions(omh)).toEqual([]);
    expect(notices(omh)).not.toContainEqual(uncheckedPush(CHECK));
    expect(await push(omh)).toEqual(allowed);

    expect(questions(omh)).toEqual([expect.stringMatching(/c0\.ts:4 .* Push unverified\?$/)]);
    expect(notices(omh)).toContainEqual(uncheckedPush(CHECK));
    expect(helpers(omh)).toHaveLength(1);
    expect(await rules(omh)).toEqual(["review", "no-receipt"]);
  });

  test("and a check that fails too give one refusal that holds both", async () => {
    await using omh = await changed({
      ...found(blocking),
      exec: () => ({ exitCode: 1, output: "(fail) adds\n1 fail\n" }),
    });

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(/\n\| \(fail\) adds\n\| 1 fail\n.+c0\.ts:4/s),
    });
    expect(notices(omh)).toEqual([reviewing(await headOf(omh), CHECK)]);
    expect(await push(omh)).toEqual(allowed);

    expect(questions(omh)).toEqual([expect.stringMatching(/c0\.ts:4 .* 1 fail\. Push anyway\?$/)]);
    expect(await rules(omh)).toEqual(["red", "red"]);
  });

  test("that finds nothing is told also when the check beside it fails, which only the refusal tells", async () => {
    await using omh = await changed({
      ...found(),
      exec: () => ({ exitCode: 1, output: "1 fail\n" }),
    });

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(/^OMH ran .+\n\| 1 fail\n/s),
    });
    const tree = await headOf(omh);
    expect(notices(omh)).toEqual([reviewing(tree, CHECK), clean(tree)]);
  });

  test.each([
    {
      about: "the user's earlier file",
      rule: "uncommitted",
      run: { exitCode: 0 },
      uncommitted: { "notes.md": "mine\n" },
    },
    { about: "a check that failed", rule: "red", run: { exitCode: 1, output: "1 fail\n" } },
  ])("comes before the question about $about", async ({ rule, run, uncommitted }) => {
    const committed = async (script: FakeScripts) => {
      const omh = await changed(script, uncommitted);
      await ran(omh, shell(omh, CHECK), run);
      return omh;
    };
    await using read = await committed(found());
    expect(await push(read)).toEqual(allowed);
    const tree = await headOf(read);
    expect(notices(read)).toEqual([reviewing(tree, undefined), clean(tree)]);
    expect(await reviews(read)).toHaveLength(1);
    expect(questions(read)).toEqual([
      expect.stringMatching(
        /^Professor Snape \(Critic\) read this commit and found nothing that blocks it\. .+\?$/
      ),
    ]);
    expect(await rules(read)).toEqual([rule]);

    await using blocked = await committed(found(blocking));
    expect(await push(blocked)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("c0.ts:4"),
    });
    expect(notices(blocked)).toEqual([reviewing(await headOf(blocked), undefined)]);
    expect(asked(blocked)).toEqual([]);
    expect(await push(blocked)).toEqual(allowed);
    expect(helpers(blocked)).toHaveLength(1);
    expect(questions(blocked)).toEqual([expect.stringMatching(/c0\.ts:4 .+\?$/)]);
    expect(await rules(blocked)).toEqual(["review", rule]);
  });

  test("leaves the user's earlier files out of what the Critic reads", async () => {
    await using omh = await changed(found(), { "notes.md": "mine\n", "a.ts": "mine too\n" });
    await push(omh);
    const [helper] = helpers(omh);
    expect(helper?.prompt).toContain("\n4 files, +4 -0\n");
    expect(helper?.prompt).not.toContain("notes.md");
  });

  test("reads nothing of the branch the quest started on and left", async () => {
    await using omh = await critical();
    await omh.repo.git("switch", "-qc", "open-pr");
    await commit(omh, "open-pr.ts");
    await publish(omh, "open-pr");
    await omh.driver.emitUserPrompt(userPrompt("Now the next issue", { agent: AGENT.plan }));
    await omh.repo.git("switch", "-qc", "next", "origin/main");
    await change(omh);

    expect(await push(omh)).toEqual(allowed);

    const [helper] = helpers(omh);
    expect(helper?.prompt).toContain("\n4 files, +4 -0\n");
    expect(helper?.prompt).not.toContain("open-pr.ts");
  });

  test("covers the work of an earlier quest that no push took", async () => {
    await using omh = await changed();
    await omh.driver.emitUserPrompt(userPrompt("One more thing", { agent: AGENT.plan }));
    await commit(omh, "more.ts");

    expect(await push(omh)).toEqual(allowed);

    expect((await omh.ctx.runner.read("s1"))?.quest).toBe(2);
    expect(helpers(omh)).toHaveLength(1);
    expect(helpers(omh)[0]?.prompt).toContain("\n5 files, +5 -0\n");
  });

  test.each([
    ["", {}],
    [", beside a file of theirs", { "notes.md": "mine\n" }],
  ])("comes for no quest that only pushed the user's commits%s", async (_, uncommitted) => {
    await using omh = await changed(undefined, uncommitted);
    await omh.driver.emitUserPrompt(userPrompt("Push my branch", { agent: AGENT.plan }));

    expect(await push(omh)).toEqual(allowed);

    expect((await omh.ctx.runner.read("s1"))?.quest).toBe(2);
    expect(helpers(omh)).toEqual([]);
  });

  test("comes for no push from another worktree, whose commit may have its pass", async () => {
    await using omh = await changed();
    await ran(omh, shell(omh, CHECK));
    await using other = await linkedWorktree(omh.repo, "--detach");

    expect(await ran(omh, shell(omh, `git -C ${other.path} push`))).toEqual(allowed);

    expect(helpers(omh)).toEqual([]);
  });

  test("is no review of the quest that a prompt started meanwhile", async () => {
    await using omh = await changed();
    omh.driver.script.createHelper = async () => {
      await omh.driver.emitUserPrompt(userPrompt("Plan the next one", { agent: AGENT.plan }));
      return { submits: [{ defects: [] }] };
    };

    expect(await push(omh)).toEqual(allowed);

    expect((await omh.ctx.runner.read("s1"))?.quest).toBe(2);
    expect(await reviews(omh)).toEqual([]);
  });

  test("comes after every other refusal, and for no question about another worktree", async () => {
    await using omh = await changed({ ask: () => ({ kind: "option", id: "cancel" }) });
    const refused = async (
      line: string,
      rule: RowOf<"ship">["rule"],
      step: string = randomUUID()
    ) => {
      await ran(omh, shell(omh, line, { step }));
      expect((await rules(omh)).at(-1)).toBe(rule);
      expect(helpers(omh)).toEqual([]);
    };

    await refused("git commit -qam x && git push", "commit-first");
    await omh.driver.emitToolBefore(shell(omh, "git commit -qam x", { step: "m1" }));
    await refused("git push", "commit-first", "m1");
    await refused("git push --all", "other-commit");
    await refused("git push origin nowhere", "unreadable");
    await using other = await linkedWorktree(omh.repo);
    await commit({ repo: other }, "d.ts");
    await refused(`git -C ${other.path} push`, "elsewhere");
    expect(asked(omh)).toEqual([]);
    await refused(`git -C ${other.path} push`, "elsewhere");
    expect(asked(omh)).toHaveLength(1);
    await writeFile(join(omh.repo.path, "d.ts"), "//\n");
    await refused("git push", "uncommitted");
  });

  test("comes once for a push and its PR, also when the push went out on the user's yes", async () => {
    await using omh = await changed();
    await push(omh);
    expect(await ran(omh, shell(omh, "gh pr create --fill"))).toEqual(allowed);
    expect(helpers(omh)).toHaveLength(1);

    await using red = await changed();
    await ran(red, shell(red, CHECK), { exitCode: 1 });
    expect(await push(red)).toEqual(allowed);
    expect(await ran(red, shell(red, "gh pr create --fill"))).toEqual(allowed);
    expect(helpers(red)).toHaveLength(1);
    expect(await verdicts(red)).toEqual(["confirmed", "ok"]);
  });

  const TURNS = [
    { turn: "first", before: 0, start: changed },
    { turn: "second", before: 1, start: fixed },
  ];

  test.each(TURNS)(
    "is shared with a PR command sent beside the push, and refuses both: the $turn",
    async ({ before, start }) => {
      await using omh = await start();
      const waiting = bothWaiting(omh);
      omh.driver.script.createHelper = () =>
        waiting.then(() => ({ submits: [{ defects: [blocking] }] }));

      const both = [shell(omh, "git push"), shell(omh, "gh pr create --fill")];
      const outcomes = await Promise.all(both.map((call) => omh.driver.emitToolBefore(call)));

      expect(outcomes).toMatchObject([{ kind: "refused" }, { kind: "refused" }]);
      expect(helpers(omh)).toHaveLength(before + 1);
      expect(await reviews(omh)).toHaveLength(before + 1);
      expect(asked(omh)).toEqual([]);
    }
  );

  test.each(TURNS)(
    "interrupted, ends the helper, stores and posts nothing, and comes with the next push: the $turn",
    async ({ before, start }) => {
      const reading = Promise.withResolvers<AbortSignal>();
      await using omh = await start({
        createHelper: ({ signal }) => {
          reading.resolve(signal);
          return new Promise<never>(() => {});
        },
      });
      await ran(omh, shell(omh, CHECK));
      const posted = notices(omh).length;
      const call = new AbortController();

      const outcome = omh.driver.emitToolBefore(shell(omh, "git push"), call.signal);
      const helper = await reading.promise;
      call.abort();

      expect(await outcome).toMatchInlineSnapshot(`
        {
          "kind": "refused",
          "reason": "OMH: the push was interrupted before the Critic's review of its commit came back.",
        }
      `);
      expect(helper.aborted).toBe(true);
      expect(await reviews(omh)).toHaveLength(before);
      expect((await omh.rows()).filter((row) => row.kind === "review")).toHaveLength(before);
      expect(notices(omh)).toHaveLength(posted + 1);

      omh.driver.script.createHelper = () => ({ submits: [{ defects: [] }] });
      expect(await push(omh)).toEqual(allowed);
      expect(helpers(omh)).toHaveLength(before + 2);
    }
  );

  test.each(["receipt", "review"] as const)(
    "interrupted just as the %s is written, posts no line for it",
    async (kind) => {
      await using omh = await changed();
      const call = new AbortController();
      const { trace } = omh.ctx;
      const append = trace.append.bind(trace);
      trace.append = (row) => {
        if (row.kind === kind) call.abort();
        return append(row);
      };

      await omh.driver.emitToolBefore(shell(omh, "git push"), call.signal);

      const tree = await headOf(omh);
      const end = { receipt: passed(tree), review: clean(tree) }[kind];
      expect(notices(omh)).not.toContainEqual(end);
    }
  );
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
});
