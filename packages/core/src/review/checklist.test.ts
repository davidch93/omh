import { expect, test } from "bun:test";
import type { DiffStat } from "../git";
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

test("the checklist holds the ask verbatim, then what code knows about the change", () => {
  const state = questState({
    ask: 'Make `sum()` handle "empty" lists.\n\n```ts\nsum([]) // 0\n```',
    followUps: ["and don't touch `avg`"],
    plan: {
      file: "/plan.md",
      inTree: false,
      steps: [
        { text: "Fix sum", accept: "sum([]) returns 0", done: true },
        { text: "Tidy", done: true },
      ],
      approved: true,
      stops: 0,
    },
    guardFlags: [{ kind: "test-skipped", path: "src/sum.test.ts", detail: "test.skip added" }],
    receipts: [{ command: "check", exit: 0, tree: "t1", tail: "", ms: 0, at: 0, by: "omh" }],
  });

  expect(
    renderChecklist(state, { tree: "t1", stat, diff: "-return xs[0];\n+return 0;\n" })
  ).toMatchInlineSnapshot(`
    "# Review the change from tree t0 to tree t1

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

    ## The plan's acceptance checks

    - sum([]) returns 0

    ## Guard flags

    - test-skipped in src/sum.test.ts: test.skip added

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

test("a diff too large to send is read file by file, and a plan not approved adds no checks", () => {
  const state = questState({
    plan: {
      file: "/plan.md",
      inTree: false,
      steps: [{ text: "Fix sum", accept: "sum([]) returns 0", done: false }],
      approved: false,
      stops: 0,
    },
  });

  expect(renderChecklist(state, { tree: "t1", stat })).toMatchInlineSnapshot(`
    "# Review the change from tree t0 to tree t1

    ## The ask

    <ask>
    Fix the failing test
    </ask>

    ## Guard flags

    None.

    ## The project's check

    It has no result for this tree yet.

    ## Diffstat

    - modified src/sum.ts (+2 -1)
    - renamed src/old.ts → src/new.ts (+0 -0)
    2 files, +2 -1

    ## Diff

    The diff is too large to include. Read the diff of each file in the diffstat, lockfiles aside, with \`git diff t0 -- <path>\`, which compares that tree with the work tree. For a file git does not track, it shows nothing or a deletion, so read the file."
  `);
});

test.each([
  [1, "It failed on this tree."],
  [null, "It failed on this tree."],
])("a receipt with exit %p reads as failed", (exit, status) => {
  const state = questState({
    receipts: [{ command: "check", exit, tree: "t1", tail: "", ms: 0, at: 0, by: "omh" }],
  });

  expect(renderChecklist(state, { tree: "t1", stat, diff: "" })).toContain(status);
});
