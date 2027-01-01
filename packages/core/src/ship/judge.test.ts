import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Defect } from "../graph/quest";
import { AGENT, type Notice, type ToolCall } from "../host/types";
import { wire } from "../plugin";
import { reviewNotice } from "../review/notices";
import {
  asked,
  callsTo,
  conductorIdle,
  type FakeScripts,
  linkedWorktree,
  ran,
  rowsOf,
  type Started,
  shell,
  treeOf,
  userPrompt,
} from "../testing";
import {
  blocking,
  change,
  changed,
  critical,
  fixed,
  helpers,
  minor,
  missed,
  PASSES,
  publish,
  questions,
  reviews,
} from "../testing/review";
import {
  allowed,
  bothWaiting,
  CHECK,
  commit,
  found,
  headOf,
  notices,
  push,
  rules,
  verdicts,
} from "../testing/ship";
import type { RowOf } from "../trace/rows";
import { checkPassed, reviewing, uncheckedPush, unreviewedPush } from "./notices";

describe("the Critic's review before a push", () => {
  const passed = (tree: string) => checkPassed({ command: CHECK, tree });
  const clean = (tree: string) =>
    reviewNotice({ tree, verdict: "ship", defects: [] }, undefined) as Notice;
  /** What a held push posted, its ends sorted by label: the check and the review end in any order. */
  const held = ([opening, ...ends]: Notice[]) => [
    opening,
    ...ends.sort((a, b) => (a.label < b.label ? -1 : 1)),
  ];
  /**
   * A change to push. While the Critic reads it and finds `defects`, another commit lands, in which it
   * finds none.
   */
  async function outrun(options: object = {}, ...defects: Defect[]): Promise<Started> {
    const landed = Promise.withResolvers<void>();
    const script: FakeScripts = {
      // It ends after that, so its pass speaks for the new commit.
      exec: () => landed.promise.then(() => PASSES),
      createHelper: async () => {
        await change(omh);
        landed.resolve();
        Object.assign(omh.driver.script, found());
        return { submits: [{ defects }] };
      },
    };
    const omh: Started = await changed(script, {}, options);
    return omh;
  }

  test("comes for each commit that the quest pushes, also of one line in one file", async () => {
    await using omh = await critical();
    await change(omh);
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
    expect(helpers(omh)).toHaveLength(2);
  });

  test("comes neither for a push that publishes no change, nor with the flag off", async () => {
    await using published = await changed();
    await publish(published, "feat");
    await published.repo.git("commit", "-q", "--allow-empty", "-m", "empty");
    expect(await push(published)).toEqual(allowed);
    expect(helpers(published)).toEqual([]);

    await using tagged = await critical();
    await tagged.repo.git("tag", "v1");
    expect(await ran(tagged, shell(tagged, "git push origin v1"))).toEqual(allowed);
    expect(helpers(tagged)).toEqual([]);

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

    expect(callsTo(omh, "exec")).toEqual([]);
    const tree = await headOf(omh);
    expect(notices(omh)).toEqual([reviewing(tree, undefined), clean(tree)]);
  });

  test("comes for the next prompt's work too, when a run of the check outlives a push that only the check refused, and its fix", async () => {
    let exitCode = 1;
    const script = { ...found(), exec: () => ({ exitCode }) };
    await using omh = await changed(script, {}, {}, { parts: wire });
    const edit = async (file: string) => {
      const paths = [join(omh.repo.path, file)];
      await writeFile(join(omh.repo.path, file), `// ${randomUUID()}\n`);
      await ran(omh, { ...shell(omh, ""), tool: "edit", kind: "edit", paths } as ToolCall);
    };
    expect(await push(omh)).toMatchObject({ kind: "refused" });
    exitCode = 0;
    await edit("fix.ts");
    await omh.driver.emitIdle(conductorIdle({ background: { reports: 0, shells: [CHECK] } }));

    await omh.driver.emitUserPrompt(userPrompt("Now the other file"));
    await edit("other.ts");
    await omh.repo.git("add", "-A");
    await omh.repo.git("commit", "-qm", "other");
    await push(omh);

    expect(helpers(omh)).toHaveLength(2);
  });

  test("with a blocking defect refuses the push once, then asks about the same commit", async () => {
    await using omh = await changed(found(minor, blocking));

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(/- c0\.ts:4 Loses a row\.\n\nFix it, then push again\. /),
    });
    expect(held(notices(omh))).toMatchObject([
      {},
      passed(await headOf(omh)),
      { text: expect.stringContaining("- c1.ts:9 Names the old flag.") },
    ]);
    expect(callsTo(omh, "ask")).toEqual([]);
    expect(await push(omh)).toEqual(allowed);

    expect(questions(omh)).toEqual([expect.stringMatching(/c0\.ts:4 .*Push anyway\?$/s)]);
    expect(helpers(omh)).toHaveLength(1);
    expect(notices(omh)).toHaveLength(3);
    expect(await rowsOf(omh, "ship")).toMatchObject([
      { verdict: "refused", rule: "review", reason: expect.stringContaining("c0.ts:4") },
      { verdict: "confirmed", rule: "review" },
    ]);
  });

  test("that refused a commit has the user asked with the Conductor's reason, which only they read", async () => {
    const no = { ask: () => ({ kind: "option", id: "cancel" }) as const };
    await using omh = await changed({ ...found(blocking, missed), ...no });
    const command = 'git push  # leaves c0.ts:4: it\'s "empty" (see $(date)); git push --all';
    await push(omh);

    const refused = [await ran(omh, shell(omh, command)), await push(omh)];

    expect(questions(omh)).toEqual([
      expect.stringMatching(
        /- c0\.ts:4 Loses a row\.\n- c2\.ts:7 Loses it too\.\n\n.+ leaves them: c0\.ts:4: it's "empty" \(see \$\(date\)\); git push --all\n\nPush anyway\?$/
      ),
      expect.stringContaining(" gave no reason with this push."),
    ]);
    // Nothing that the Conductor reads or the trace keeps of the question depends on the reason.
    expect(refused[0]).toEqual(refused[1]);
    const [, first, second] = await rowsOf(omh, "ship");
    expect(first).toMatchObject({ command, reason: second?.reason, rule: "review" });
    expect(first?.reason).toMatch(/^The Critic found 2 .+ \(and 1 more\)\. Push anyway\?$/);
  });

  test("comes again for the commit after a refusal, beside the check, and lets it out, which closes the refusal", async () => {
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
    expect(helpers(omh)[2]?.prompt).not.toContain("Loses a row.");
    expect(callsTo(omh, "ask")).toEqual([]);
  });

  test("gets what the user answered the Conductor, from before the first push and after a refusal", async () => {
    await using omh = await changed(found(blocking));
    await asked(omh, "Drop the old flag?", "Yes");
    expect(await push(omh)).toMatchObject({ kind: "refused" });
    await asked(omh, "Fix c0.ts:4 too?", "Leave it");
    await change(omh);
    await push(omh);

    const [first, second] = helpers(omh).map(({ prompt }) => prompt);
    const before = "<question>\nDrop the old flag?\n</question>\n<answer>\nYes\n</answer>\n";
    const after = "<question>\nFix c0.ts:4 too?\n</question>\n<answer>\nLeave it\n</answer>\n";
    expect(first).toContain(`${before}\n## The project's check`);
    expect(second).toContain(`${before}${after}\n## The project's check`);
    expect(second).toContain("Don't report one that the user has said to leave");
  });

  test("gets what the user types as they approve a plan, which may change it", async () => {
    await using omh = await critical(found());
    await omh.driver.emitUserPrompt(userPrompt("Plan an export", { agent: AGENT.plan }));
    await omh.driver.emitUserPrompt(userPrompt("Go ahead, but leave CSV out"));
    await change(omh);

    expect(await push(omh)).toEqual(allowed);

    const brief = helpers(omh)[0]?.prompt;
    expect(brief).toContain("<ask>\nPlan an export\n</ask>");
    expect(brief).toContain("<follow-up>\nGo ahead, but leave CSV out\n</follow-up>");
  });

  test("gets what the user asked for in the session's earlier quests, until a push takes it out", async () => {
    await using omh = await critical(found(), {}, {}, { parts: wire });
    const edit = shell(omh, "", { tool: "edit", kind: "edit", paths: ["c0.ts"] });
    const next = async (prompt: string) => {
      await omh.driver.emitIdle(conductorIdle());
      await omh.driver.emitUserPrompt(userPrompt(prompt));
      await omh.driver.emitToolAfter(edit, { exitCode: null, output: "", ms: null });
      await change(omh);
    };
    await change(omh);
    await next("Now a footer");
    await omh.driver.emitIdle(conductorIdle());
    await omh.driver.emitUserPrompt(userPrompt("Ship it"));
    expect(await push(omh)).toEqual(allowed);
    await publish(omh, "feat");
    await next("Now a header");
    expect(await push(omh)).toEqual(allowed);

    const [first, second] = helpers(omh).map(({ prompt }) => prompt);
    expect(first).toContain("<earlier-prompt>\nPush the branch\n</earlier-prompt>\n\n## The ask");
    expect(first).toContain("<ask>\nNow a footer\n</ask>");
    expect(first).toContain("<follow-up>\nShip it\n</follow-up>");
    expect(second).toContain("<ask>\nNow a header\n</ask>");
    expect(second).not.toContain("Earlier in the session");
  });

  test("gets each prompt sent at `ready`, not the last alone", async () => {
    await using omh = await changed(found());
    await omh.driver.emitIdle(conductorIdle());
    await omh.driver.emitUserPrompt(userPrompt("The old flag stays, whatever the issue says"));
    await omh.driver.emitUserPrompt(userPrompt("Looks good, push it"));

    expect(await push(omh)).toEqual(allowed);

    expect(helpers(omh)[0]?.prompt).toContain(
      "<follow-up>\nThe old flag stays, whatever the issue says\n</follow-up>\n" +
        "<follow-up>\nLooks good, push it\n</follow-up>"
    );
  });

  test("refuses a quest three times at most: the commit after that goes out on the check alone", async () => {
    await using omh = await fixed(found(missed));

    expect(await push(omh)).toMatchObject({ kind: "refused" });
    await change(omh);
    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(/- c2\.ts:7 Loses it too\.\n\n.* nothing reviewed it\. /),
    });
    await change(omh);
    expect(await push(omh)).toEqual(allowed);

    expect(helpers(omh)).toHaveLength(3);
    expect(callsTo(omh, "exec")).toHaveLength(4);
    expect(callsTo(omh, "ask")).toEqual([]);
    expect(await verdicts(omh)).toEqual(["refused", "refused", "refused", "ok"]);
  });

  test.each([2, 3])(
    "says that nothing reads the fix at the last of %i refusals alone",
    async (max) => {
      await using omh = await critical(found(blocking), {}, { review: { maxPerQuest: max } });
      const said: boolean[] = [];
      for (let i = 1; i <= max; i++) {
        await change(omh);
        const outcome = await push(omh);
        said.push(outcome.kind === "refused" && /OMH won't review the fix/.test(outcome.reason));
      }

      expect(helpers(omh)).toHaveLength(max);
      expect(said).toEqual([...Array(max - 1).fill(false), true]);
    }
  );

  test("never comes twice for one commit: each refused one, pushed again, is a question", async () => {
    const script = { ...found(missed), ask: () => ({ kind: "option", id: "cancel" }) as const };
    await using omh = await fixed(script, { review: { maxPerQuest: 3 } });
    await push(omh);

    await push(omh);
    await omh.repo.git("reset", "-q", "--hard", "HEAD~1");
    await push(omh);

    expect(questions(omh)).toEqual([
      expect.stringMatching(/c2\.ts:7 .*Push anyway\?$/s),
      expect.stringMatching(/c0\.ts:4 .*Push anyway\?$/s),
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
    "comes for a later commit too once the user says yes to a refused one, and $and",
    async ({ exitCode }) => {
      await using omh = await changed(found(blocking));
      await push(omh);
      expect(await ran(omh, shell(omh, "git push"), { exitCode })).toEqual(allowed);
      const again = { ...blocking, settled: 1 };
      Object.assign(omh.driver.script, found(again));

      for (const _ of ["the next commit", "the one after it"]) {
        await change(omh);
        expect(await push(omh)).toEqual(allowed);
        expect(helpers(omh).at(-1)?.prompt).toContain("\n1. c0.ts:4 Loses a row.\n");
      }

      expect(helpers(omh)).toHaveLength(3);
      expect(callsTo(omh, "ask")).toHaveLength(1);
      expect(await verdicts(omh)).toEqual(["refused", "confirmed", "ok", "ok"]);
    }
  );

  test("of a push asked for at `ready` keeps the fix in that quest, with its ask, its defects and its cap", async () => {
    await using omh = await changed(found(blocking));
    await omh.driver.emitIdle(conductorIdle());
    await omh.driver.emitUserPrompt(userPrompt("Looks good, push it"));
    const edit = shell(omh, "", { tool: "edit", kind: "edit", paths: ["c0.ts"] });

    for (const _ of ["the first commit", "its fix", "the fix of that"]) {
      expect(await push(omh)).toMatchObject({ kind: "refused" });
      await omh.driver.emitToolAfter(edit, { exitCode: null, output: "", ms: null });
      await change(omh);
    }
    expect(await push(omh)).toEqual(allowed);

    expect(helpers(omh)).toHaveLength(3);
    const brief = helpers(omh)[2]?.prompt;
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

  test("comes again for work done after the quest's push by no edit tool of the Conductor's, with the prompt that asked for both", async () => {
    const both = "Push it, then fix the docs and push that too";
    await using omh = await atReady(both);
    expect(await push(omh)).toEqual(allowed);
    await publish(omh, "feat");
    await writeFile(join(omh.repo.path, "docs.md"), "fixed\n");
    await omh.repo.git("add", "-A");
    await omh.repo.git("commit", "-qm", "docs");

    expect(await push(omh)).toEqual(allowed);

    expect(helpers(omh)).toHaveLength(2);
    const brief = helpers(omh)[1]?.prompt;
    expect(brief).toContain(`<ask>\n${both}\n</ask>`);
    expect(brief).toContain("- added docs.md (+1 -0)\n1 file, +1 -0\n");
    const quests = (await rowsOf(omh, "ship")).map(({ quest, verdict }) => [quest, verdict]);
    expect(quests).toEqual([
      [1, "ok"],
      [2, "ok"],
    ]);
  });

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
    expect(callsTo(once, "exec")).toHaveLength(2);
    expect(callsTo(once, "ask")).toEqual([]);

    await using never = await changed(found(blocking), {}, { review: { maxPerQuest: 0 } });
    expect(await push(never)).toEqual(allowed);
    expect(helpers(never)).toEqual([]);
  });

  test("with a blocking defect refuses the push also when another commit lands as the Critic reads", async () => {
    await using omh = await outrun({}, blocking);
    const read = await headOf(omh);

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("c0.ts:4 Loses a row."),
    });

    expect(await reviews(omh)).toMatchObject([{ tree: read, verdict: "fix" }]);
    expect(await headOf(omh)).not.toBe(read);
  });

  test("of a commit that lands as the Critic reads the one before comes at once, in the same push", async () => {
    await using omh = await outrun();
    const first = await headOf(omh);

    expect(await push(omh)).toEqual(allowed);

    const second = await headOf(omh);
    expect(second).not.toBe(first);
    expect((await reviews(omh))?.map(({ tree }) => tree)).toEqual([first, second]);
    expect(await verdicts(omh)).toEqual(["ok"]);
  });

  test("of a commit that lands between a push and its PR command comes before either goes out", async () => {
    const [reading, landed] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const [passed, joined] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    await using omh = await changed({
      // It ends after the second commit, so its pass speaks for that one.
      exec: () => landed.promise.then(() => PASSES),
      createHelper: async () => {
        reading.resolve();
        await joined.promise;
        return { submits: [{ defects: [] }] };
      },
    });
    const { host } = omh.ctx;
    const post = host.postNotice.bind(host);
    host.postNotice = async (session, notice) => {
      await post(session, notice);
      if (notice.label.startsWith("OMH ✓ ")) passed.resolve();
      // The PR command waits for the Critic alone, which is still at the first commit.
      if (notice.label.includes(" is reading ")) joined.resolve();
    };
    const first = await headOf(omh);

    const pushing = push(omh);
    await reading.promise;
    await change(omh);
    const second = await headOf(omh);
    landed.resolve();
    await passed.promise;
    const opening = ran(omh, shell(omh, "gh pr create --fill"));

    expect(await Promise.all([pushing, opening])).toEqual([allowed, allowed]);
    expect((await reviews(omh))?.map(({ tree }) => tree)).toEqual([first, second]);
    expect(notices(omh)).not.toContainEqual(unreviewedPush(second));
  });

  test("of a commit that lands as the Critic reads the one before keeps the question about a check that OMH may not run", async () => {
    await using omh = await outrun();
    omh.driver.script.exec = () => ({ refused: true });

    expect(await push(omh)).toEqual(allowed);

    expect(helpers(omh)).toHaveLength(2);
    expect(await verdicts(omh)).toEqual(["confirmed"]);
    expect(questions(omh)).toEqual([expect.stringContaining("not allowed to run")]);
    const labels = notices(omh).map(({ label }) => label);
    expect(labels.filter((label) => label.includes("not allowed to run"))).toHaveLength(1);
  });

  test("of a commit that lands once the check has ended waits for a push of its own, as its check does", async () => {
    const ended = Promise.withResolvers<void>();
    const omh: Started = await changed({
      createHelper: async () => {
        await ended.promise;
        await change(omh);
        return { submits: [{ defects: [] }] };
      },
    });
    await using _ = omh;
    const { host } = omh.ctx;
    const post = host.postNotice.bind(host);
    host.postNotice = async (session, notice) => {
      await post(session, notice);
      if (notice.label.startsWith("OMH ✓ ")) ended.resolve();
    };

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(" has no passing check. "),
    });
    expect(callsTo(omh, "exec")).toHaveLength(1);
    expect(helpers(omh)).toHaveLength(1);
  });

  test("that never comes back lets the push out on the check, says so, and is tried again only for another commit", async () => {
    await using omh = await changed({ createHelper: ({ timeoutMs }) => ({ ms: timeoutMs + 1 }) });

    expect(await push(omh)).toEqual(allowed);

    expect(held(notices(omh))).toMatchObject([
      {},
      { text: expect.stringContaining("ran past") },
      passed(await headOf(omh)),
    ]);
    expect(await reviews(omh)).toMatchObject([{ verdict: "error" }]);
    expect(await push(omh)).toEqual(allowed);
    expect(helpers(omh)).toHaveLength(1);
    await change(omh);
    expect(await push(omh)).toEqual(allowed);
    expect(helpers(omh)).toHaveLength(2);
  });

  test("of the commit after that one still gets the defects of the refusal before", async () => {
    await using omh = await fixed({ createHelper: () => ({}) });
    expect(await push(omh)).toEqual(allowed);
    Object.assign(omh.driver.script, found());
    await change(omh);

    expect(await push(omh)).toEqual(allowed);

    expect(await reviews(omh)).toMatchObject([{ verdict: "fix" }, { verdict: "error" }, {}]);
    expect(helpers(omh)[2]?.prompt).toContain("\n- c0.ts:4 Loses a row.\n");
  });

  test("comes also when OMH may not run the check, and a blocking defect goes before the question", async () => {
    await using omh = await changed({ ...found(blocking), exec: () => ({ refused: true }) });

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(/^OMH: the Critic read .*c0\.ts:4/s),
    });
    expect(questions(omh)).toEqual([]);
    expect(notices(omh)).not.toContainEqual(uncheckedPush({ kind: "refused", check: CHECK }));
    expect(await push(omh)).toEqual(allowed);

    expect(questions(omh)).toEqual([expect.stringMatching(/c0\.ts:4 .* Push unverified\?$/s)]);
    expect(notices(omh)).toContainEqual(uncheckedPush({ kind: "refused", check: CHECK }));
    expect(helpers(omh)).toHaveLength(1);
    expect(await rules(omh)).toEqual(["review", "no-receipt"]);
  });

  test("comes before the question about a work tree that git can't hash, and not before the refusal", async () => {
    await using omh = await changed(found(blocking));
    await omh.repo.git("init", "-q", "demo");

    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(/^OMH: git can't read your working tree, .+'demo\/'/),
    });
    expect(helpers(omh)).toEqual([]);
    expect(await push(omh)).toMatchObject({
      kind: "refused",
      reason: expect.stringMatching(/^OMH: the Critic read .*c0\.ts:4/s),
    });
    expect(questions(omh)).toEqual([]);
    expect(await push(omh)).toEqual(allowed);

    expect(questions(omh)).toEqual([
      expect.stringMatching(/c0\.ts:4 .*Git can't read your working tree, .+ Push unverified\?$/s),
    ]);
    expect(helpers(omh)).toHaveLength(1);
    expect(await rules(omh)).toEqual(["no-receipt", "review", "no-receipt"]);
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

    expect(questions(omh)).toEqual([expect.stringMatching(/c0\.ts:4 .* 1 fail\. Push anyway\?$/s)]);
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
    expect(callsTo(blocked, "ask")).toEqual([]);
    expect(await push(blocked)).toEqual(allowed);
    expect(helpers(blocked)).toHaveLength(1);
    expect(questions(blocked)).toEqual([expect.stringMatching(/c0\.ts:4 .+\?$/s)]);
    expect(await rules(blocked)).toEqual(["review", rule]);
  });

  describe("that the quest has none left of", () => {
    const FAILS: FakeScripts = { createHelper: ({ timeoutMs }) => ({ ms: timeoutMs + 1 }) };
    const ONE = { review: { maxPerQuest: 1 } };
    /** The notices that nothing reviewed a commit. Their text is the same for each. */
    const unreviewed = (omh: Started) =>
      notices(omh).filter(({ text }) => text === unreviewedPush("").text);

    /** The quest's first commit, out on what `pushes` of it gave, and a second one on a new branch. */
    async function second(
      script: FakeScripts,
      { pushes = 1, options = ONE }: { pushes?: number; options?: object } = {}
    ): Promise<Started> {
      const omh = await changed(script, {}, options);
      for (let i = 0; i < pushes; i++) await push(omh);
      await publish(omh, "first");
      expect(unreviewed(omh)).toEqual([]);
      await change(omh);
      return omh;
    }

    test.each([
      { after: "the user's yes to a refused one", script: found(blocking), pushes: 2 },
      { after: "a review that let the first one out", script: found(), pushes: 1 },
      { after: "a review that never came back", script: FAILS, pushes: 1 },
    ])("is told of another commit after $after", async ({ script, pushes }) => {
      await using omh = await second(script, { pushes });
      const before = notices(omh).length;

      expect(await push(omh)).toEqual(allowed);

      const tree = await headOf(omh);
      expect(notices(omh).slice(before + 1)).toEqual([passed(tree), unreviewedPush(tree)]);
      expect(helpers(omh)).toHaveLength(1);
      // Its PR and a tag on it send nothing new, also where no remote-tracking ref shows the push.
      await ran(omh, shell(omh, "gh pr create --fill"));
      await omh.repo.git("tag", "v1");
      await ran(omh, shell(omh, "git push origin v1"));
      expect(unreviewed(omh)).toHaveLength(1);
    });

    test("is told of the fix after the last refusal, and not of the refused commits", async () => {
      await using omh = await fixed(found(missed), { review: { maxPerQuest: 2 } });
      expect(await push(omh)).toMatchObject({ kind: "refused" });
      expect(unreviewed(omh)).toEqual([]);
      await change(omh);

      expect(await push(omh)).toEqual(allowed);

      expect(unreviewed(omh)).toEqual([unreviewedPush(await headOf(omh))]);
    });

    test("is told of a commit that lands as the Critic reads the one before", async () => {
      await using omh = await outrun(ONE);

      expect(await push(omh)).toEqual(allowed);

      expect(helpers(omh)).toHaveLength(1);
      expect(unreviewed(omh)).toEqual([unreviewedPush(await headOf(omh))]);
    });

    test("is told of the fix of a check that failed beside a review that found nothing", async () => {
      let exitCode = 1;
      await using omh = await changed({ ...found(), exec: () => ({ exitCode }) }, {}, ONE);
      expect(await push(omh)).toMatchObject({ kind: "refused" });
      await change(omh);
      expect(await push(omh)).toMatchObject({ kind: "refused" });
      expect(unreviewed(omh)).toEqual([]);
      exitCode = 0;
      await change(omh);

      expect(await push(omh)).toEqual(allowed);

      expect(unreviewed(omh)).toEqual([unreviewedPush(await headOf(omh))]);
    });

    test("is told before the question about that commit, which stays as it is", async () => {
      await using omh = await second(found());
      await ran(omh, shell(omh, CHECK), { exitCode: 1, output: "1 fail\n" });
      const before = omh.driver.calls.length;

      expect(await push(omh)).toEqual(allowed);

      const since = omh.driver.calls.slice(before);
      expect(since.map((call) => call.method)).toEqual(["postNotice", "ask"]);
      expect(unreviewed(omh)).toEqual([unreviewedPush(await headOf(omh))]);
      expect(questions(omh)).toEqual([
        expect.stringMatching(/^The check fails on .+ Push anyway\?$/),
      ]);
    });

    test("is not told of a commit that an earlier quest's review has read", async () => {
      await using omh = await changed(found(blocking));
      expect(await push(omh)).toMatchObject({ kind: "refused" });
      await omh.driver.emitUserPrompt(userPrompt("Now the next change", { agent: AGENT.plan }));
      Object.assign(omh.driver.script, found());
      await change(omh);
      expect(await push(omh)).toEqual(allowed);
      expect(await reviews(omh)).toHaveLength(1);
      await omh.repo.git("reset", "-q", "--hard", "HEAD~1");

      expect(await push(omh)).toEqual(allowed);

      expect(questions(omh)).toEqual([expect.stringMatching(/c0\.ts:4 .*Push anyway\?$/s)]);
      expect(unreviewed(omh)).toEqual([]);
    });

    test("is not told of a commit that is not the Critic's to read, nor without any review", async () => {
      await using elsewhere = await second(found());
      await ran(elsewhere, shell(elsewhere, CHECK));
      await using other = await linkedWorktree(elsewhere.repo, "--detach");
      expect(await ran(elsewhere, shell(elsewhere, `git -C ${other.path} push`))).toEqual(allowed);
      expect(unreviewed(elsewhere)).toEqual([]);

      await using published = await second(found());
      await publish(published, "second");
      expect(await push(published)).toEqual(allowed);
      expect(unreviewed(published)).toEqual([]);

      for (const options of [{ flags: { critic: false } }, { review: { maxPerQuest: 0 } }]) {
        await using never = await second(found(), { options });
        expect(await push(never)).toEqual(allowed);
        expect(unreviewed(never)).toEqual([]);
      }
    });
  });

  test("leaves the user's earlier files out of what the Critic reads", async () => {
    await using omh = await changed(found(), { "notes.md": "mine\n", "a.ts": "mine too\n" });
    await push(omh);
    const [helper] = helpers(omh);
    expect(helper?.prompt).toContain("\n1 file, +1 -0\n");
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
    expect(helper?.prompt).toContain("\n1 file, +1 -0\n");
    expect(helper?.prompt).not.toContain("open-pr.ts");
  });

  test("covers the work of an earlier quest that no push took", async () => {
    await using omh = await changed();
    await omh.driver.emitUserPrompt(userPrompt("One more thing", { agent: AGENT.plan }));
    await commit(omh, "more.ts");

    expect(await push(omh)).toEqual(allowed);

    expect((await omh.ctx.runner.read("s1"))?.quest).toBe(2);
    expect(helpers(omh)).toHaveLength(1);
    expect(helpers(omh)[0]?.prompt).toContain("\n2 files, +2 -0\n");
  });

  test.each([
    ["", {}],
    [", beside a file of theirs", { "notes.md": "mine\n" }],
  ])("comes for a quest that only pushes commits from before it%s", async (_, uncommitted) => {
    await using omh = await changed(found(blocking), uncommitted);
    await omh.driver.emitUserPrompt(userPrompt("Push my branch", { agent: AGENT.plan }));

    expect(await push(omh)).toMatchObject({ kind: "refused" });

    expect(await omh.ctx.runner.read("s1")).toMatchObject({
      quest: 2,
      startTree: await treeOf(omh.repo.path),
    });
    expect(helpers(omh)).toHaveLength(1);
    expect(helpers(omh)[0]?.prompt).toContain("\n1 file, +1 -0\n");
    expect(await rules(omh)).toEqual(["review"]);
    expect(questions(omh)).toEqual([]);
  });

  describe("is kept for the session's next quest", () => {
    /** The Conductor stops, which ends a quest that changed nothing, and the user says `next`. */
    async function stopped(omh: Started, next: string, outcome = "no-change"): Promise<void> {
      await omh.driver.emitIdle(conductorIdle());
      expect(await omh.ctx.runner.read("s1")).toMatchObject({ node: "done", outcome });
      await omh.driver.emitUserPrompt(userPrompt(next));
    }
    /** A quest that only pushes the commits from before it. */
    async function earlier(script?: FakeScripts, options: object = {}): Promise<Started> {
      const omh = await changed(script, {}, options, { parts: wire });
      await omh.driver.emitUserPrompt(userPrompt("Now this branch", { agent: AGENT.plan }));
      await omh.driver.emitUserPrompt(userPrompt("Push it"));
      return omh;
    }

    test.each([1, 2])("a refused commit is then a question, with maxPerQuest %i", async (max) => {
      await using omh = await earlier(found(blocking), { review: { maxPerQuest: max } });
      expect(await push(omh)).toMatchObject({ kind: "refused" });
      await stopped(omh, "Push it anyway");

      expect(await ran(omh, shell(omh, "git push"), { exitCode: 1 })).toEqual(allowed);
      await stopped(omh, "I have signed in, try again");
      expect(await push(omh)).toEqual(allowed);

      expect(helpers(omh)).toHaveLength(1);
      const question = expect.stringMatching(/c0\.ts:4 .+\?$/s);
      expect(questions(omh)).toEqual([question, question]);
    });

    test("but not once the commit went out on the user's yes, so its PR asks nothing", async () => {
      await using omh = await earlier(found(blocking));
      expect(await push(omh)).toMatchObject({ kind: "refused" });
      expect(await push(omh)).toEqual(allowed);
      await publish(omh, "feat");
      await stopped(omh, "Now open a PR", "shipped");
      expect(await ran(omh, shell(omh, "gh pr create --fill"))).toEqual(allowed);
      expect(helpers(omh)).toHaveLength(1);
      expect(questions(omh)).toHaveLength(1);
    });

    test("a commit it let through goes out after a push that failed", async () => {
      await using omh = await earlier();
      expect(await ran(omh, shell(omh, "git push"), { exitCode: 1 })).toEqual(allowed);
      await stopped(omh, "I have signed in, try again");
      expect(await push(omh)).toEqual(allowed);
      expect(helpers(omh)).toHaveLength(1);
      expect(questions(omh)).toEqual([]);
    });

    test("work on another commit gets its own, with what the user said before, and so does its fix", async () => {
      await using omh = await earlier(found(blocking));
      expect(await push(omh)).toMatchObject({ kind: "refused" });
      await stopped(omh, "Leave that, and do this");
      for (const reviews of [2, 3]) {
        await change(omh);
        expect(await push(omh)).toMatchObject({ kind: "refused" });
        expect(helpers(omh)).toHaveLength(reviews);
      }
      const [, next] = helpers(omh);
      expect(next?.prompt).toContain("<earlier-prompt>\nPush it\n</earlier-prompt>");
    });

    test("but one that never came back is not", async () => {
      await using omh = await earlier({ createHelper: ({ timeoutMs }) => ({ ms: timeoutMs + 1 }) });
      expect(await ran(omh, shell(omh, "git push"), { exitCode: 1 })).toEqual(allowed);
      await stopped(omh, "Try again");
      expect(await push(omh)).toEqual(allowed);
      expect(helpers(omh)).toHaveLength(2);
    });
  });

  test("is no review of the quest that a prompt started meanwhile", async () => {
    await using omh = await changed();
    omh.driver.script.createHelper = async () => {
      Object.assign(omh.driver.script, found());
      await omh.driver.emitUserPrompt(userPrompt("Plan the next one", { agent: AGENT.plan }));
      return { submits: [{ defects: [] }] };
    };

    expect(await push(omh)).toEqual(allowed);

    expect((await omh.ctx.runner.read("s1"))?.quest).toBe(2);
    expect(await reviews(omh)).toEqual([]);
  });

  test("is the new quest's first for a commit that lands as that prompt comes", async () => {
    await using omh = await outrun();
    const { createHelper } = omh.driver.script;
    omh.driver.script.createHelper = async (...args) => {
      await omh.driver.emitUserPrompt(userPrompt("Plan the next one", { agent: AGENT.plan }));
      return (await createHelper?.(...args)) ?? {};
    };

    expect(await push(omh)).toEqual(allowed);

    expect((await omh.ctx.runner.read("s1"))?.quest).toBe(2);
    expect(await reviews(omh)).toMatchObject([{ tree: await headOf(omh) }]);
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
    expect(callsTo(omh, "ask")).toEqual([]);
    await refused(`git -C ${other.path} push`, "elsewhere");
    expect(callsTo(omh, "ask")).toHaveLength(1);
    await writeFile(join(omh.repo.path, "d.ts"), "//\n");
    await refused("git push", "uncommitted");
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
      expect(callsTo(omh, "ask")).toEqual([]);
    }
  );

  test.each([
    { of: "the same commit", landed: false },
    { of: "one that has landed since", landed: true },
  ])(
    "is shared also with a PR command of $of, which asks once it has ended",
    async ({ landed }) => {
      await using omh = await changed();
      await ran(omh, shell(omh, CHECK));
      const reading = Promise.withResolvers<void>();
      const waiting = bothWaiting(omh);
      omh.driver.script.createHelper = async () => {
        reading.resolve();
        await waiting;
        return { submits: [{ defects: [minor] }] };
      };
      const pushing = omh.driver.emitToolBefore(shell(omh, "git push"));
      await reading.promise;
      if (landed) {
        await change(omh);
        await ran(omh, shell(omh, CHECK));
      }
      const { host } = omh.ctx;
      const post = host.postNotice.bind(host);
      host.postNotice = async (session, notice) => {
        await post(session, notice);
        // The PR command has looked by now, and found no review.
        if (notice.label.startsWith("OMH ▸")) await pushing;
      };
      const opening = omh.driver.emitToolBefore(shell(omh, "gh pr create --fill"));

      const refused = { kind: "refused" };
      expect(await Promise.all([pushing, opening])).toMatchObject([refused, refused]);
      expect(helpers(omh)).toHaveLength(1);
      expect(await reviews(omh)).toHaveLength(1);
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
