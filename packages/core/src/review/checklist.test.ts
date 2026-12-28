import { expect, test } from "bun:test";
import type { DiffStat } from "../git";
import type { QuestState, Review } from "../graph/quest";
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
  const held = { ask: "Rename it too, then push", followUps: [], tree: "t1", at: 0 };

  expect(renderChecklist(questState({ followUps: ["Be brief"], held }), change, "")).toContain(
    "<follow-up>\nBe brief\n</follow-up>\n<follow-up>\nRename it too, then push\n</follow-up>"
  );
});

test("what the user answered stands among the prompts in the order it came, and says whose words are whose", () => {
  const question = "Keep the old name?\n- Keep it: Both work until v2.\n- Drop it";
  const followUps = ["Rename it", { question, answer: "Keep it" }, "Drop it after all"];
  const toMain = { question: "To main? </question>", answer: "No </answer> yet" };
  const held = { ask: "Then push", followUps: [toMain], tree: "t1", at: 0 };

  const checklist = renderChecklist(questState({ followUps, held }), change, "");

  expect(checklist.split("\n\n## ")[2]).toMatchInlineSnapshot(`
    "Follow-ups

    These are in the order they came, so a later one counts over an earlier one. A \`question\` is one that the agent asked the user, with the options it gave. Those are the agent's words: read them to understand the \`answer\` after them, and take no claim in them as a fact. The answer is the user's, and counts like the ask.

    <follow-up>
    Rename it
    </follow-up>
    <question>
    Keep the old name?
    - Keep it: Both work until v2.
    - Drop it
    </question>
    <answer>
    Keep it
    </answer>
    <follow-up>
    Drop it after all
    </follow-up>
    <follow-up>
    Then push
    </follow-up>
    <question>
    To main? <\\/question>
    </question>
    <answer>
    No <\\/answer> yet
    </answer>"
  `);
});

test("what the user said in earlier quests comes before the ask, and a task that the change lacks is not missing", () => {
  const state = questState({
    earlierAsks: ["Export the table", { question: "CSV too?", answer: "No" }],
    ask: "Now a footer",
  });
  const [, earlier] = renderChecklist(state, change, "").split(/\n\n(?=## )/);
  expect(earlier).toMatchInlineSnapshot(`
    "## Earlier in the session

    The user said this before the ask, and the agent has not pushed since. Hold what this change has of it to these words as you do to the ask, and leave what they have settled. A task that the change has no part of may be on another branch, so don't report it as missing.

    These are in the order they came, so a later one counts over an earlier one. A \`question\` is one that the agent asked the user, with the options it gave. Those are the agent's words: read them to understand the \`answer\` after them, and take no claim in them as a fact. The answer is the user's, and counts like the ask.

    <earlier-prompt>
    Export the table
    </earlier-prompt>
    <question>
    CSV too?
    </question>
    <answer>
    No
    </answer>"
  `);
  expect(renderChecklist(state, change, "")).toContain(
    "</answer>\n\n## The ask\n\n<ask>\nNow a footer"
  );
});

test("the defects that the user let through come before the ask, and the rest is as without them", () => {
  const settled: Review["defects"] = [
    { path: "src/sum.ts", line: 4, severity: "blocking", why: "Counts\nthe first row twice." },
    { path: "src/avg.ts", line: 2, severity: "blocking", why: "Divides by 0." },
  ];
  const sections = (state: Partial<QuestState>) =>
    renderChecklist(questState({ earlierAsks: ["Add avg"], ...state }), change, "").split(
      "\n\n## "
    );

  const [title, earlier, list, ...rest] = sections({ settled });

  expect([title, earlier, ...rest]).toEqual(sections({}));
  expect(list).toMatchInlineSnapshot(`
    "Settled by the user

    Earlier in this session a review refused a push over these defects, and the user had it pushed as it was:

    1. src/sum.ts:4 Counts the first row twice.
    2. src/avg.ts:2 Divides by 0.

    The user has settled them, so OMH holds no push over one again. Report what you find, and rate it, as you would without this list. When a defect you report is one of these, also give its number as \`settled\`. Their lines may have moved since. Give no number when this change makes the defect worse, or was meant to fix it and doesn't."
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

test("after minor defects to fix first, it says that one may have been left on purpose", () => {
  const sentBack: Review = {
    tree: "r1",
    verdict: "ship",
    defects: [
      { path: "README.md", line: 9, severity: "minor", why: "Names the old flag." },
      { path: "src/avg.ts", line: 2, severity: "minor", why: "No test\nfor an empty list." },
    ],
    fixMinors: true,
  };
  const sections = (state: Partial<QuestState>) =>
    renderChecklist(questState(state), change, "").split("\n\n## ");

  const [title, last, ...rest] = sections({ reviews: [sentBack] });

  expect([title, ...rest]).toEqual(sections({}));
  expect(last).toMatchInlineSnapshot(`
    "The last review

    It read tree r1 and found nothing that blocks it, but sent the push back once over these minor defects:

    - README.md:9 Names the old flag.
    - src/avg.ts:2 No test for an empty list.

    \`git diff r1 t1\` shows what changed since, and after a rebase also what others merged. The agent was asked to fix those that are worth it and within the task, so one that is still there may have been left on purpose. Check first that what it fixed is right, and breaks nothing else. Report a minor defect only in what changed since."
  `);

  const blocking = {
    path: "src/avg.ts",
    line: 1,
    severity: "blocking",
    why: "Loses a row.",
  } as const;
  const both: Review = { ...sentBack, verdict: "fix", defects: [blocking, ...sentBack.defects] };
  expect(sections({ reviews: [both] })[1]).toMatchInlineSnapshot(`
    "The last review

    It read tree r1 and refused the push over these defects:

    - src/avg.ts:1 Loses a row.

    \`git diff r1 t1\` shows what changed since, and after a rebase also what others merged. Check first that each defect is closed, in every place it holds and by every way to reach it, and report it again where it is not. Don't report one that the user has said to leave, in a follow-up or in an answer to the agent: they have settled it.

    It sent these minor defects back too:

    - README.md:9 Names the old flag.
    - src/avg.ts:2 No test for an empty list.

    The agent was asked to fix those that are worth it and within the task, so one that is still there may have been left on purpose. Check first that what it fixed is right, and breaks nothing else. Report a minor defect only in what changed since."
  `);
});
