import { describe, expect, test } from "bun:test";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { receipts } from "../gate/receipts";
import { AGENT, type SessionRef, type ToolCall } from "../host/types";
import { MODULES, wire } from "../plugin";
import {
  callsTo,
  conductorIdle,
  type FakeScripts,
  linkedWorktree,
  questOf,
  ran,
  rowsOf,
  type Started,
  type StartOptions,
  shExec,
  shell,
  startOnFake,
  tempDir,
  treeOf,
  userPrompt,
} from "../testing";
import { blocking, change, changed, helpers, PASSES } from "../testing/review";
import {
  allowed,
  answers,
  CHECK,
  commit,
  found,
  headOf,
  push,
  questing,
  rules,
  steps,
  verdicts,
} from "../testing/ship";
import { shipGuard } from "./guard";

const openQuestion = (omh: Started) => omh.ctx.host.hasOpenQuestion({ id: "s1" });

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

    expect(await push(omh)).toEqual(allowed);

    const row = { v: 1, kind: "ship", ts: 7_000, session: "s1", quest: 1 } as const;
    expect(await rowsOf(omh, "ship")).toEqual([
      { ...row, command: "git push", tree, verdict: "ok" },
    ]);
    expect(omh.driver.calls).toEqual([]);
  });

  test("is judged on the commit, not on the working tree the check passed on", async () => {
    await using omh = await questing();
    await writeFile(join(omh.repo.path, "a.ts"), "export const fixed = true;\n");
    await ran(omh, shell(omh, CHECK));

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(" leaves out a.ts."),
    });
    expect(await rules(omh)).toEqual(["uncommitted"]);
    await omh.repo.git("commit", "-qam", "fix");
    expect(await push(omh)).toEqual(allowed);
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
    expect(await push(omh)).toEqual(allowed);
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
    expect(callsTo(omh, "ask")).toEqual([]);

    expect(await ran(omh, shell({ repo: other }, "git push"))).toEqual(allowed);
    expect(await ran(omh, shell({ repo: third }, "git push"))).toEqual(allowed);
    expect(callsTo(omh, "ask")).toHaveLength(2);
    expect(await verdicts(omh)).toEqual(["refused", "confirmed", "confirmed"]);

    await omh.driver.emitUserPrompt(userPrompt("Plan the next change", { agent: AGENT.plan }));
    await commit({ repo: other }, "d.ts");
    expect(await ran(omh, shell({ repo: other }, "git push"))).toMatchObject({ kind: "refused" });
    expect(callsTo(omh, "ask")).toHaveLength(2);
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
    expect(await rowsOf(omh, "ship")).toMatchObject([unreadable, unreadable]);
    expect((await rowsOf(omh, "ship")).map((row) => row.tree)).toEqual([undefined, undefined]);
  });

  test("when the working tree cannot be hashed runs on a passing commit, and is refused once and then asked about on another", async () => {
    await using omh = await questing();
    await ran(omh, shell(omh, CHECK));
    await writeFile(join(omh.repo.path, ".git", "index"), "not an index");
    expect(await push(omh)).toEqual(allowed);

    await using unchecked = await questing(answers({ kind: "option", id: "push" }));
    await writeFile(join(unchecked.repo.path, ".git", "index"), "not an index");
    expect(await push(unchecked)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(/^OMH: git can't read your working tree, .+ index file /),
    });
    expect(unchecked.driver.calls).toEqual([]);
    expect(await push(unchecked)).toEqual(allowed);
    expect(steps(unchecked.driver)).toEqual(["ask"]);
    expect(await rules(unchecked)).toEqual(["no-receipt", "no-receipt"]);
    expect(await verdicts(unchecked)).toEqual(["refused", "confirmed"]);
  });

  test("before the first commit runs, and writes a row with no tree", async () => {
    await using omh = await startOnFake({ modules: [shipGuard], options: { check: CHECK } });
    await omh.driver.emitUserPrompt(userPrompt("Push it"));

    expect(await ran(omh, shell(omh, "git push"), { exitCode: 1 })).toEqual(allowed);
    const [row] = await rowsOf(omh, "ship");
    expect(row?.verdict).toBe("ok");
    expect(row).not.toHaveProperty("tree");
  });

  test("is refused when the guard itself fails", async () => {
    const broken = () => {
      throw new Error("the host opened no form");
    };
    await using omh = await questing({ options: {}, script: { ask: broken } });
    expect(await push(omh)).toMatchInlineSnapshot(`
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
    expect(await rowsOf(omh, "ship")).toEqual([]);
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
    expect(await rowsOf(omh, "ship")).toEqual([]);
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
        ...found(),
      }),
    });
    await commit(omh, "by-mine.ts");
    expect(await ran(omh, mine(omh, "git push"))).toMatchObject({ kind: "refused" });
    expect(steps(omh.driver)).toEqual([]);

    expect(await push(omh)).toEqual(allowed);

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
        ...found(),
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

    expect(omh.driver.calls).toEqual([]);

    await omh.repo.git("tag", "v2");
    expect(await ran(omh, shell(omh, "git push origin v2"))).toEqual(allowed);
    // No remote has the tag's commit.
    expect(steps(omh.driver)).toEqual(["createHelper"]);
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
    expect(callsTo(omh, "exec")).toEqual([]);

    await omh.repo.git("switch", "-q", "other");
    expect(await ran(omh, shell(omh, "git push origin other"))).toEqual(allowed);

    expect(callsTo(omh, "exec")).toHaveLength(1);
    expect((await rowsOf(omh, "ship")).at(-1)).toMatchObject({
      verdict: "ok",
      tree: await headOf(omh),
    });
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
  const pushBeside = (omh: Started) => ran(omh, beside(omh, "git push"));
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
    expect(await pushBeside(omh)).toMatchObject(held);

    expect(await committing).toMatchObject({ kind: "allowed" });
  });

  test("is judged on the new commit once that has ended", async () => {
    await using omh = await edited();
    const commits = beside(omh, "git commit -qam x");
    await omh.driver.emitToolBefore(commits);
    expect(await pushBeside(omh)).toMatchObject(held);
    await omh.repo.git("commit", "-qam", "x");
    await omh.driver.emitToolAfter(commits, ended);

    expect(await pushBeside(omh)).toEqual(allowed);

    expect(callsTo(omh, "exec")).toHaveLength(1);
    expect((await rowsOf(omh, "ship")).at(-1)).toMatchObject({
      verdict: "ok",
      tree: await headOf(omh),
    });
  });

  test("is refused, and again in one later step, when that moved to the background", async () => {
    await using omh = await edited();
    const commits = beside(omh, "git commit -qam x");
    await omh.driver.emitToolBefore(commits);
    await omh.driver.emitToolAfter(commits, { ...ended, exitCode: null });

    expect(await pushBeside(omh)).toMatchObject(held);
    expect(await push(omh)).toMatchObject(held);
    expect(await push(omh)).toEqual(allowed);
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

    expect(await pushBeside(omh)).toEqual(allowed);
  });

  test("is judged as usual when that is another session's, or another agent's", async () => {
    await using omh = await edited();
    await omh.driver.emitToolBefore(beside(omh, "git commit -qam x", { session: { id: "s2" } }));
    await omh.driver.emitToolBefore(beside(omh, "git commit -qam x", { agent: "build" }));

    expect(await pushBeside(omh)).toEqual(allowed);
  });
});

describe("a push of files that something else changed while the check ran", () => {
  /** Fails once `bad.txt` is there. */
  const REAL = "test ! -f bad.txt";
  const breaks = (omh: Started) => writeFile(join(omh.repo.path, "bad.txt"), "x\n");
  const leaveRunning = (omh: Started, line: string) =>
    ran(omh, shell(omh, line), { exitCode: null });
  const withShell = conductorIdle({ background: { reports: 0, shells: ["npm run codegen"] } });

  /** OMH's own modules on a real check, with a file changed since the quest began. */
  async function working(exec: NonNullable<FakeScripts["exec"]>): Promise<Started> {
    const ask = () => ({ kind: "option", id: "cancel" }) as const;
    const omh = await questing({
      modules: MODULES,
      parts: wire,
      options: { check: REAL },
      script: { exec, ask },
    });
    await writeFile(join(omh.repo.path, "a.ts"), "export const a = 2;\n");
    return omh;
  }

  test("is refused when they break the check that the Conductor's own run beside them passed", async () => {
    await using omh = await working(shExec);
    const [check, other] = ["m1", "m1"].map((step) => shell(omh, REAL, { step }));
    if (!check || !other) throw new Error("no calls");
    await omh.driver.emitToolBefore(check);
    await omh.driver.emitToolBefore(other);
    await breaks(omh);
    for (const call of [other, check]) {
      await omh.driver.emitToolAfter(call, { exitCode: 0, output: "", ms: 1 });
    }
    await commit(omh, "two.ts");

    expect(await push(omh)).toMatchObject({ kind: "refused" });
    expect(await rules(omh)).toEqual(["red"]);
  });

  test("is asked about as failing when a shell in the background broke it during OMH's run at a stop", async () => {
    let runs = 0;
    await using omh = await working(async (line, options) => {
      const done = await shExec(line, options);
      if (runs++ === 0) await breaks(omh);
      return done;
    });
    await leaveRunning(omh, "npm run codegen");
    await omh.driver.emitIdle(withShell);
    await omh.repo.git("add", "-A");
    await omh.repo.git("commit", "-qm", "two");

    expect(await push(omh)).toMatchObject({ kind: "refused" });
    expect((await rowsOf(omh, "ship")).at(-1)).toMatchObject({ verdict: "declined", rule: "red" });
    // The second run at the stop saw what was there, so the push needs none.
    expect(runs).toBe(2);
    expect((await rowsOf(omh, "receipt")).map(({ exit, counted }) => [exit, counted])).toEqual([
      [0, false],
      [1, true],
    ]);
  });

  test("is a question at the second push of a commit beside a dev server that logs into the work tree", async () => {
    const logs = () => appendFile(join(omh.repo.path, "dev.log"), "GET /\n");
    await using omh = await working(async (line, options) => {
      await logs();
      return shExec(line, options);
    });
    await omh.repo.git("commit", "-qam", "two");
    await leaveRunning(omh, "npm run dev");
    await logs();

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(" leaves out dev.log."),
    });
    // The Conductor's own run fares no better than OMH's.
    const check = shell(omh, REAL);
    await omh.driver.emitToolBefore(check);
    await logs();
    await omh.driver.emitToolAfter(check, { exitCode: 0, output: "", ms: 1 });
    expect(callsTo(omh, "ask")).toEqual([]);
    await push(omh);

    expect(callsTo(omh, "ask").map((call) => call.args[1].text)).toEqual([
      expect.stringMatching(/ dev\.log changed while it ran, .* It leaves out: dev\.log\. /),
    ]);
    expect(callsTo(omh, "exec")).toHaveLength(2);
    expect(await verdicts(omh)).toEqual(["refused", "declined"]);
    expect((await questOf(omh)).receipts).toEqual([]);
  });
});

describe("a push the guard asks about", () => {
  /** A quest whose check failed on the commit, then a push. */
  async function pushRed(options: StartOptions) {
    const omh = await questing(options);
    await ran(omh, shell(omh, CHECK), { exitCode: 1, output: "118 pass\n2 fail\n" });
    const question = expect.stringMatching(/^The check fails on .+: 2 fail\. Push anyway\?$/);
    return { omh, question, outcome: await push(omh) };
  }

  test("runs on the user's yes, which the row records as confirmed", async () => {
    const { omh, question, outcome } = await pushRed(answers({ kind: "option", id: "push" }));
    await using _ = omh;

    expect(outcome).toEqual(allowed);
    expect(callsTo(omh, "ask").map((call) => call.args[1])).toEqual([
      {
        title: "a push needs your answer",
        text: question,
        options: [
          { id: "push", label: "Push" },
          { id: "cancel", label: "Don't push" },
        ],
      },
    ]);
    expect(await rowsOf(omh, "ship")).toMatchObject([
      { verdict: "confirmed", rule: "red", reason: question },
    ]);
  });

  test("then opened as a PR asks nothing more, until another commit", async () => {
    const { omh } = await pushRed({
      script: { ask: () => ({ kind: "option", id: "push" }), exec: () => ({ exitCode: 1 }) },
    });
    await using _ = omh;

    expect(await ran(omh, shell(omh, "gh pr create --fill"))).toEqual(allowed);
    expect(callsTo(omh, "ask")).toHaveLength(1);
    expect(await verdicts(omh)).toEqual(["confirmed", "ok"]);

    await commit(omh, "b.ts");
    await push(omh);
    expect((await rowsOf(omh, "ship")).at(-1)).toMatchObject({ verdict: "refused", rule: "red" });
  });

  test("then opened as a PR asks nothing more, though the prompt asked for more work, the work tree has moved and a line ran elsewhere", async () => {
    await using omh = await questing({
      parts: wire,
      script: { ask: () => ({ kind: "option", id: "push" }), exec: () => ({ exitCode: 0 }) },
    });
    await commit(omh, "b.ts");
    await omh.driver.emitIdle(conductorIdle());
    await omh.driver.emitUserPrompt(userPrompt("Drop b.ts, open a PR, then fix the docs"));
    await commit(omh, "c.ts");
    await ran(omh, shell(omh, CHECK), { exitCode: 1 });
    expect(await push(omh)).toEqual(allowed);
    await writeFile(join(omh.repo.path, "server.log"), "a line\n");
    await using other = await linkedWorktree(omh.repo);
    await commit({ repo: other }, "d.ts");

    const elsewhere = `cd ${other.path} && gh pr create --fill`;
    expect(await ran(omh, shell(omh, elsewhere))).toMatchObject({ kind: "refused" });
    expect(await ran(omh, shell(omh, "gh pr create --fill"))).toEqual(allowed);

    expect(callsTo(omh, "ask")).toHaveLength(1);
    expect(await verdicts(omh)).toEqual(["confirmed", "refused", "ok"]);
  });

  test.each([
    ["no", { kind: "option", id: "cancel" }, "declined", "They chose not to push."],
    ["words", { kind: "text", text: "fix it first" }, "declined", 'They answered: "fix it first".'],
    ["nothing", { kind: "dismissed" }, "refused", "They gave no answer."],
  ] as const)("is refused when the user says %s", async (_, answer, verdict, said) => {
    const { omh, question, outcome } = await pushRed(answers(answer));
    await using _omh = omh;

    expect(outcome).toMatchObject({ kind: "refused", reason: expect.stringContaining(said) });
    expect(await rowsOf(omh, "ship")).toMatchObject([{ verdict, rule: "red", reason: question }]);
  });

  test("tells the Conductor what OMH asked and what the user said", async () => {
    await using omh = await questing({
      ...answers({ kind: "option", id: "cancel" }),
      options: {},
    });
    expect(await push(omh)).toMatchInlineSnapshot(`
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

    expect(await push(omh)).toEqual(allowed);
    expect(callsTo(omh, "ask")).toHaveLength(1);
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

describe("the user's answer about a push", () => {
  const YES = { kind: "option", id: "push" } as const;
  /** A change that OMH has refused once, so that pushed again it is a question. */
  async function refusedOnce(exec: NonNullable<FakeScripts["exec"]>): Promise<Started> {
    const omh = await changed({ ...found(blocking), exec });
    expect(await push(omh)).toMatchObject({ kind: "refused" });
    return omh;
  }
  /** Another commit of the Conductor's, sent in the same step as the push that waits. */
  const commitBeside = async (omh: Started, step: string) => {
    const commits = shell(omh, "git commit -qam x", { step });
    expect(await omh.driver.emitToolBefore(commits)).toEqual(allowed);
    await change(omh);
    await omh.driver.emitToolAfter(commits, { exitCode: 0, output: "", ms: 80 });
  };

  test.each([
    { of: "the user's, over a review", rule: "review", exec: () => PASSES, land: change },
    {
      of: "the user's, over a failed check",
      rule: "red",
      exec: () => ({ exitCode: 1, output: "1 fail\n" }),
      land: change,
    },
    {
      of: "the Conductor's, sent right after the push",
      rule: "review",
      exec: () => PASSES,
      land: commitBeside,
    },
  ])("as a yes lets out no commit that landed since: $of", async ({ rule, exec, land }) => {
    await using omh = await refusedOnce(exec);
    const about = await headOf(omh);
    omh.driver.script.ask = async () => {
      await land(omh, "m1");
      return YES;
    };

    expect(await ran(omh, shell(omh, "git push", { step: "m1" }))).toMatchInlineSnapshot(`
      {
        "kind": "refused",
        "reason": "OMH: \`HEAD\` has moved since the user was asked about this push, and their yes was for the commit before. Push again: OMH then judges the new one.",
      }
    `);
    expect(await rowsOf(omh, "ship")).toMatchObject([
      { verdict: "refused", rule },
      { verdict: "refused", rule: "commit-first", tree: about },
    ]);
    expect((await questOf(omh)).shippedTree).toBeUndefined();

    // Their yes settled nothing, so the new commit is checked, and read as the one after a refusal.
    Object.assign(omh.driver.script, { exec: () => PASSES, ...found() });
    const runs = callsTo(omh, "exec").length;
    expect(await push(omh)).toEqual(allowed);
    expect(callsTo(omh, "exec")).toHaveLength(runs + 1);
    expect(helpers(omh)).toHaveLength(2);
    expect(callsTo(omh, "ask")).toHaveLength(1);
    const tree = await headOf(omh);
    expect((await rowsOf(omh, "ship")).at(-1)).toMatchObject({ verdict: "ok", tree });
  });

  test("as a yes lets nothing out, and says why, when git can no longer read the commit", async () => {
    await using omh = await refusedOnce(() => PASSES);
    omh.driver.script.ask = async () => {
      await writeFile(join(omh.repo.path, ".git", "HEAD"), "damaged\n");
      return YES;
    };

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("git could not read the commit you're pushing in"),
    });
    expect(await rules(omh)).toEqual(["review", "unreadable"]);
  });

  test("as a no is what the Conductor reads, also when a commit has landed since", async () => {
    await using omh = await refusedOnce(() => PASSES);
    omh.driver.script.ask = async () => {
      await change(omh);
      return { kind: "option", id: "cancel" };
    };

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("They chose not to push."),
    });
    expect(await verdicts(omh)).toEqual(["refused", "declined"]);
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
    await push(omh);
    expect(await shippedWork()).toBeUndefined();

    // A pass on the commit lets the push run, with the quest's own new file still uncommitted.
    await commit(omh, "b.ts");
    await ran(omh, shell(omh, CHECK));
    await writeFile(join(omh.repo.path, "c.ts"), "export {};\n");
    await push(omh);
    expect(await shippedWork()).toBeUndefined();
    expect(await verdicts(omh)).toEqual(["ok", "ok"]);

    await using beside = await questing({}, { "notes.md": "mine\n" });
    await beside.repo.git("stash", "--include-untracked", "-q");
    await ran(beside, shell(beside, CHECK));
    await beside.repo.git("stash", "pop", "-q");
    const work = await treeOf(beside.repo.path);
    await push(beside);
    expect((await beside.ctx.runner.read("s1"))?.shippedWork).toBe(work);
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
