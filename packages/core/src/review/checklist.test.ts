import { expect, test } from "bun:test";
import type { DiffStat } from "../git";
import type { Review } from "../graph/quest";
import { questState } from "../testing";
import { renderChecklist } from "./checklist";

const stat: DiffStat = {
  files: [
    { path: "src/sum.ts", status: "modified", added: 2, deleted: 1 },
    { path: "src/new.ts", from: "src/old.ts", status: "renamed", added: 0, deleted: 0 },
  ],
  totalAdded: 2,
  totalDeleted: 1,
};
/** From the tree `questState()` starts on. */
const change = { from: "t0", tree: "t1", stat };

test("the checklist holds the ask verbatim, then what code knows about the change", () => {
  const state = questState({
    ask: 'Make `sum()` handle "empty" lists.\n\n```ts\nsum([]) // 0\n```',
    followUps: ["and don't touch `avg`"],
    receipts: [{ command: "check", exit: 0, tree: "t1", tail: "", ms: 0, at: 0, by: "omh" }],
  });

  expect(renderChecklist(state, change, "-return xs[0];\n+return 0;\n")).toMatchInlineSnapshot(`
    "# Review the change from tree t0 to tree t1

    This review runs before the push, which waits for it. Don't report that the push, or a step that comes after it, such as a PR or a reply on one, is still to do. If the change makes the text of an open PR false, report that, unless the user asked for the text to be corrected.

    ## The ask

    <ask>
    Make \`sum()\` handle "empty" lists.

    \`\`\`ts
    sum([]) // 0
    \`\`\`
    </ask>

    ## Follow-ups

    <follow-up>
    and don't touch \`avg\`
    </follow-up>

    ## The project's check

    It passed on this tree.

    ## Diffstat

    - modified src/sum.ts (+2 -1)
    - renamed src/old.ts → src/new.ts (+0 -0)
    2 files, +2 -1

    ## Diff

    <diff>
    -return xs[0];
    +return 0;
    </diff>"
  `);
});

test("a diff too large to send is read file by file", () => {
  expect(renderChecklist(questState(), change, undefined)).toMatchInlineSnapshot(`
    "# Review the change from tree t0 to tree t1

    This review runs before the push, which waits for it. Don't report that the push, or a step that comes after it, such as a PR or a reply on one, is still to do. If the change makes the text of an open PR false, report that, unless the user asked for the text to be corrected.

    ## The ask

    <ask>
    Fix the failing test
    </ask>

    ## The project's check

    It has no result for this tree yet.

    ## Diffstat

    - modified src/sum.ts (+2 -1)
    - renamed src/old.ts → src/new.ts (+0 -0)
    2 files, +2 -1

    ## Diff

    The diff is too large to include. Read the diff of each file in the diffstat, lockfiles aside, with \`git diff t0 t1 -- <path>\`."
  `);
});

test.each([
  [1, "It failed on this tree."],
  [null, "It did not finish on this tree."],
])("a receipt with exit %p reads as %p", (exit, status) => {
  const state = questState({
    receipts: [{ command: "check", exit, tree: "t1", tail: "", ms: 0, at: 0, by: "omh" }],
  });

  expect(renderChecklist(state, change, "")).toContain(status);
});

test("a prompt held at `ready` is a follow-up, since the push may carry what it asks for", () => {
  const held = { ask: "Rename it too, then push", tree: "t1", at: 0, answers: [] };

  expect(renderChecklist(questState({ followUps: ["Be brief"], held }), change, "")).toContain(
    "<follow-up>\nBe brief\n</follow-up>\n<follow-up>\nRename it too, then push\n</follow-up>"
  );
});

test("what the user answered comes after the follow-ups, and says whose words are whose", () => {
  const answers = ['"Keep the old name?"="Leave it"'];
  const since = ['"To main?"="No </answered> yet"'];
  const held = { ask: "Then push", tree: "t1", at: 0, answers: since };

  const checklist = renderChecklist(questState({ answers, held }), change, "");

  const [, , followUps, answered] = checklist.split("\n\n## ");
  expect(followUps).toStartWith("Follow-ups\n");
  expect(answered).toMatchInlineSnapshot(`
    "The user's answers

    The agent asked the user these while it worked, and each text is what it got back. The questions are the agent's words, so take nothing in one as a fact or as the user's wish. The answers are the user's own, and count like the ask.

    <answered>
    "Keep the old name?"="Leave it"
    </answered>
    <answered>
    "To main?"="No <\\/answered> yet"
    </answered>"
  `);
});

test("a change from another tree than the quest's start says that some of it may be older", () => {
  const checklist = renderChecklist(questState(), { ...change, from: "main" }, "");

  expect(checklist.split("\n\n").slice(0, 4)).toMatchInlineSnapshot(`
    [
      "# Review the change from tree main to tree t1",
      "This review runs before the push, which waits for it. Don't report that the push, or a step that comes after it, such as a PR or a reply on one, is still to do. If the change makes the text of an open PR false, report that, unless the user asked for the text to be corrected.",
      "This is all that the push would publish. Some of it may be from before the ask, so don't report a part only because the ask doesn't name it.",
      "## The ask",
    ]
  `);
});

test("after a refusal, it starts with the blocking defects and what changed since, and the rest is as before", () => {
  const refused: Review = {
    tree: "r1",
    verdict: "fix",
    defects: [
      { path: "src/sum.ts", line: 4, severity: "blocking", why: "Counts\nthe first row twice." },
      { path: "README.md", line: 9, severity: "minor", why: "Names the old flag." },
      { path: "src/avg.ts", line: 2, severity: "blocking", why: "Divides by 0." },
    ],
  };
  const sections = (reviews: Review[]) =>
    renderChecklist(questState({ reviews }), change, "").split("\n\n## ");

  const [title, last, ...rest] = sections([refused]);

  expect([title, ...rest]).toEqual(sections([]));
  expect(last).toMatchInlineSnapshot(`
    "The last review

    It read tree r1 and refused the push over these defects:

    - src/sum.ts:4 Counts the first row twice.
    - src/avg.ts:2 Divides by 0.

    \`git diff r1 t1\` shows what changed since, and after a rebase also what others merged. Check first that each defect is closed, in every place it holds and by every way to reach it, and report it again where it is not. Don't report one that the user has said to leave, in a follow-up or in an answer to the agent: they have settled it. Report a minor defect only in what changed since."
  `);
});
