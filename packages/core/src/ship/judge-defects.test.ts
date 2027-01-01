// The review's defects past the refusal over them (`judge.ts`): the minor ones, which go back once before
// the push goes out, and those that the user let through.
import { describe, expect, test } from "bun:test";
import { AGENT } from "../host/types";
import { wire } from "../plugin";
import {
  callsTo,
  conductorIdle,
  type FakeScripts,
  ran,
  rowsOf,
  type Started,
  shell,
  userPrompt,
} from "../testing";
import {
  blocking,
  change,
  changed,
  helpers,
  letOut,
  minor,
  missed,
  next,
  PASSES,
  publish,
  questions,
  reviews,
  work,
} from "../testing/review";
import { allowed, commit, found, notices, push, questing, rules, verdicts } from "../testing/ship";

describe("the Critic's review before a push", () => {
  describe("sends minor defects back once", () => {
    const TO_FIX =
      /- c1\.ts:9 Names the old flag\.\n\nBefore the push goes out, fix what is worth /;
    const told = (omh: Started) => notices(omh).map((notice) => notice.text);
    const later = { ...minor, path: "c3.ts", why: "Repeats a default." } as const;
    /** What the last review's brief says of the one before it. */
    const lastReview = (omh: Started) =>
      helpers(omh)
        .at(-1)
        ?.prompt.split("\n\n## ")
        .find((section) => section.startsWith("The last review\n"));
    /** A commit refused over a minor defect alone, with `script` from then on. */
    async function sentBack(script: FakeScripts = found(), options: object = {}): Promise<Started> {
      const omh = await changed(found(minor), {}, options, { parts: wire });
      expect(await push(omh)).toMatchObject({ kind: "refused" });
      Object.assign(omh.driver.script, script);
      return omh;
    }

    test("so alone they refuse the first push, and the same commit pushed again goes out", async () => {
      await using omh = await changed(found(minor));

      expect(await push(omh)).toMatchObject({
        kind: "refused",
        reason: expect.stringMatching(/ push the same commit again: it goes out\.$/),
      });
      expect(told(omh)).toContainEqual(expect.stringMatching(TO_FIX));
      expect(notices(omh).some((notice) => notice.quiet)).toBe(false);
      const posted = notices(omh).length;
      expect(await push(omh)).toEqual(allowed);

      expect(notices(omh)).toHaveLength(posted);
      expect(helpers(omh)).toHaveLength(1);
      expect(callsTo(omh, "ask")).toEqual([]);
      expect(await verdicts(omh)).toEqual(["refused", "ok"]);
      expect(await rules(omh)).toEqual(["minors", undefined]);
      // Later commits are reviewed too, and no minor defect sends them back.
      for (const _ of ["the next commit", "the one after it"]) {
        await change(omh);
        expect(await push(omh)).toEqual(allowed);
      }
      expect(helpers(omh)).toHaveLength(3);
    });

    test("a new commit is reviewed against them, and goes out whatever minor defects it has", async () => {
      await using omh = await sentBack(found(minor, later));
      await change(omh);

      expect(await push(omh)).toEqual(allowed);

      expect(lastReview(omh)).toContain("\n- c1.ts:9 Names the old flag.\n");
      expect(told(omh)).toContainEqual(
        expect.stringMatching(/ Repeats a default\.\n\n.* fix none /)
      );
      expect(helpers(omh)).toHaveLength(2);
    });

    test("and that counts as a review: after a blocking defect in the fix, the quest can have none left", async () => {
      await using omh = await sentBack(found(blocking, minor), { review: { maxPerQuest: 2 } });
      await change(omh);

      expect(await push(omh)).toMatchObject({
        kind: "refused",
        reason: expect.stringMatching(/- c0\.ts:4 Loses a row\.\n\n.* nothing reviewed it\. /),
      });
      await change(omh);
      expect(await push(omh)).toEqual(allowed);
      expect(helpers(omh)).toHaveLength(2);
    });

    test("beside a blocking defect, they are fixed in the round that it takes anyway", async () => {
      await using omh = await changed(found(blocking, minor));

      expect(await push(omh)).toMatchObject({
        kind: "refused",
        reason: expect.stringMatching(/ 1 blocking defect:\n- c0\.ts:4 Loses a row\.\n\nFix it, /),
      });
      expect(told(omh)).toContainEqual(expect.stringMatching(TO_FIX));
      Object.assign(omh.driver.script, found(minor));
      await change(omh);
      expect(await push(omh)).toEqual(allowed);

      expect(lastReview(omh)).toMatch(/ over these defects:\n\n- c0\.ts:4 .+\n\n- c1\.ts:9 /s);
      expect(told(omh)).toContainEqual(expect.stringMatching(/ don't fix it unless they ask\.$/));
      expect(helpers(omh)).toHaveLength(2);
    });

    test("a first review that finds nothing or never comes back refuses no push", async () => {
      await using clear = await changed(found());
      expect(await push(clear)).toEqual(allowed);
      await using failed = await changed({ createHelper: () => ({}) });
      expect(await push(failed)).toEqual(allowed);
    });

    test("with one review a quest they are only reported, since nothing would read their fix", async () => {
      const ONE = { review: { maxPerQuest: 1 } };
      await using alone = await changed(found(minor), {}, ONE);
      expect(await push(alone)).toEqual(allowed);
      expect(told(alone)).toContainEqual(expect.stringMatching(/ don't fix it unless they ask\.$/));
      expect(await rules(alone)).toEqual([undefined]);

      await using beside = await changed(found(blocking, minor), {}, ONE);
      expect(await push(beside)).toMatchObject({
        kind: "refused",
        reason: expect.stringMatching(/- c0\.ts:4 Loses a row\.\n\n.* nothing reviewed it\. /),
      });
      expect(told(beside)).toContainEqual(
        expect.stringMatching(/ don't fix it unless they ask\.$/)
      );
    });

    test("beside a failed check, they come at once with it, and the fix of both is reviewed", async () => {
      const exec = () => ({ exitCode: 1, output: "1 fail\n" });
      await using omh = await changed({ ...found(minor), exec });

      expect(await push(omh)).toMatchObject({ reason: expect.stringContaining("\n| 1 fail\n") });
      expect(told(omh)).toContainEqual(expect.stringMatching(TO_FIX));
      Object.assign(omh.driver.script, { exec: () => PASSES });
      await change(omh);
      expect(await push(omh)).toEqual(allowed);

      expect(helpers(omh)).toHaveLength(2);
      expect(await rules(omh)).toEqual(["red", undefined]);
    });

    test("they are told when the user interrupts the check that still runs beside the review", async () => {
      await using omh = await changed({ ...found(minor), exec: () => new Promise(() => {}) });
      const call = new AbortController();
      const { host } = omh.ctx;
      const post = host.postNotice.bind(host);
      host.postNotice = async (session, notice) => {
        await post(session, notice);
        if (TO_FIX.test(notice.text)) call.abort();
      };

      const outcome = await omh.driver.emitToolBefore(shell(omh, "git push"), call.signal);

      expect(outcome).toMatchObject({ kind: "refused" });
      expect(told(omh)).toContainEqual(expect.stringMatching(TO_FIX));
      Object.assign(omh.driver.script, { exec: () => PASSES });
      expect(await push(omh)).toEqual(allowed);
      expect(helpers(omh)).toHaveLength(1);
    });

    test("they come before a question, which the refusal announces", async () => {
      await using omh = await changed(found(minor), { "notes.md": "mine\n" });

      expect(await push(omh)).toMatchObject({
        reason: expect.stringMatching(/ push the same commit again: OMH then asks the user\.$/),
      });
      expect(questions(omh)).toEqual([]);
      expect(await push(omh)).toEqual(allowed);
      expect(questions(omh)).toHaveLength(1);
    });

    test("they refuse no push that the user has just let go without a check", async () => {
      const omh = await questing({
        options: { flags: { critic: true } },
        script: { ...found(minor), ask: () => ({ kind: "option", id: "push" }) },
      });
      await using _ = omh;

      expect(await push(omh)).toEqual(allowed);
      expect(questions(omh)).toHaveLength(1);
      expect(notices(omh).at(-1)?.text).toContain("Names the old flag.");
    });

    test("after `push it` at `ready`, the fix stays in the quest, and no push is refused twice", async () => {
      await using omh = await changed(found(minor), {}, {}, { parts: wire });
      await next(omh, "Looks good, push it");
      expect(await push(omh)).toMatchObject({ kind: "refused" });

      expect(await work(omh)).toEqual(allowed);

      expect(lastReview(omh)).toContain("c1.ts:9");
      const brief = helpers(omh)[1]?.prompt;
      expect(brief).toContain("<ask>\nPush the branch\n</ask>");
      expect(brief).toContain("<follow-up>\nLooks good, push it\n</follow-up>");
      expect(await omh.ctx.runner.read("s1")).toMatchObject({ quest: 1, outcome: "shipped" });
      expect(helpers(omh)).toHaveLength(2);
    });

    test.each([
      { left: "fixed", again: change },
      { left: "left", again: async () => {} },
    ])(
      "with them $left, work that goes on after the push isn't refused, and the next prompt's is",
      async ({ again }) => {
        await using omh = await sentBack(found(minor));
        await again(omh);
        await letOut(omh);
        await omh.driver.emitIdle(conductorIdle());

        expect(await work(omh)).toEqual(allowed);
        expect(await omh.ctx.runner.read("s1")).toMatchObject({ quest: 2, reopened: 1 });
        await publish(omh, "feat");
        await next(omh, "Now a footer");

        expect(await work(omh)).toMatchObject({ kind: "refused" });
        expect(await omh.ctx.runner.read("s1")).toMatchObject({ quest: 3, reopened: 0 });
      }
    );

    test("a prompt at `ready` counts, also after work that went on without one", async () => {
      await using omh = await changed(found(minor), {}, {}, { parts: wire });
      await omh.driver.emitIdle(conductorIdle());
      await change(omh);
      await ran(omh, shell(omh, "git log"));
      await next(omh, "Push it");
      expect(await omh.ctx.runner.read("s1")).toMatchObject({ quest: 1, reopened: 1 });

      expect(await push(omh)).toMatchObject({ kind: "refused" });
      expect(await omh.ctx.runner.read("s1")).toMatchObject({ quest: 1, reopened: 0 });
    });
  });

  describe("is told of the defects that the user let through", () => {
    const TOLD = ["1. c0.ts:4 Loses a row."];
    /** The defects that the last review's brief lists as settled, or `undefined` with no such list. */
    const told = (omh: Started): string[] | null | undefined =>
      helpers(omh)
        .at(-1)
        ?.prompt.split("\n\n## ")
        .find((section) => section.startsWith("Settled by the user\n"))
        ?.match(/^\d+\. .+$/gm);
    /**
     * A commit at `ready` that is refused over a blocking defect, beside a minor one. No later review
     * finds any, and the user answers each question with `answer`.
     */
    async function refused(answer = "push", before?: (omh: Started) => Promise<void>) {
      const ask = () => ({ kind: "option", id: answer }) as const;
      const omh = await changed({ ...found(blocking, minor), ask }, {}, {}, { parts: wire });
      await omh.driver.emitIdle(conductorIdle());
      await before?.(omh);
      expect(await push(omh)).toMatchObject({ kind: "refused" });
      expect(told(omh)).toBeUndefined();
      Object.assign(omh.driver.script, found());
      return omh;
    }

    test("so the next quests' pushes are refused over none of them, and still over any other", async () => {
      await using omh = await refused();
      await letOut(omh);
      await next(omh, "Now a footer");
      const settled = { ...blocking, line: 6, settled: 1 };
      Object.assign(omh.driver.script, found(settled));
      await work(omh);
      expect(told(omh)).toEqual(TOLD);
      expect(await verdicts(omh)).toEqual(["refused", "confirmed", "ok"]);
      await publish(omh, "feat");
      await next(omh, "Now a header");
      Object.assign(omh.driver.script, found(settled, missed));
      await work(omh);
      expect(await verdicts(omh)).toEqual(["refused", "confirmed", "ok", "refused"]);
      expect((await reviews(omh))?.at(-1)?.defects).toEqual([missed]);
    });

    test("when the agent works on after that push with no prompt", async () => {
      await using omh = await refused();
      await letOut(omh);
      await work(omh);
      expect(await omh.ctx.runner.read("s1")).toMatchObject({ quest: 2 });
      expect(helpers(omh)).toHaveLength(2);
      expect(told(omh)).toEqual(TOLD);
    });

    test("later in the quest of the yes, when the refusal was in the one before", async () => {
      // A quest that only pushes, so its stop ends it.
      await using omh = await refused("push", async (at) => {
        await at.driver.emitUserPrompt(userPrompt("Now this branch", { agent: AGENT.plan }));
        await at.driver.emitUserPrompt(userPrompt("Push it"));
      });
      await next(omh, "Push it anyway");
      await letOut(omh);
      await work(omh);
      const quests = (await rowsOf(omh, "ship")).map(({ quest, verdict }) => [quest, verdict]);
      expect(quests).toEqual([
        [2, "refused"],
        [3, "confirmed"],
        [3, "ok"],
      ]);
      expect(helpers(omh)).toHaveLength(2);
      expect(told(omh)).toEqual(TOLD);
    });

    test("when a rebase leaves the same patch", async () => {
      await using omh = await refused();
      await letOut(omh);
      await next(omh, "Rebase it and push");
      const patch = (await omh.repo.git("rev-parse", "HEAD")).trim();
      await omh.repo.git("switch", "-qc", "rebased", "origin/main");
      await commit(omh, "by-others.ts");
      await publish(omh, "main");
      await omh.repo.git("cherry-pick", patch);
      await push(omh);
      expect(helpers(omh)).toHaveLength(2);
      expect(told(omh)).toEqual(TOLD);
    });

    test("once each, when their push fails and they say yes to it again in the next quest", async () => {
      await using omh = await refused();
      const fails = async () =>
        expect(await ran(omh, shell(omh, "git push"), { exitCode: 1 })).toEqual(allowed);
      await fails();
      await next(omh, "Try again");
      await fails();
      await work(omh);
      expect(await verdicts(omh)).toEqual(["refused", "confirmed", "confirmed", "ok"]);
      expect(helpers(omh)).toHaveLength(2);
      expect(told(omh)).toEqual(TOLD);
    });

    test("and of none that they didn't", async () => {
      await using omh = await refused("cancel");
      expect(await push(omh)).toMatchObject({ kind: "refused" });
      await next(omh, "Now a footer");
      await work(omh);
      expect(helpers(omh)).toHaveLength(2);
      expect(told(omh)).toBeUndefined();
    });
  });
});
