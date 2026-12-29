import { expect, test } from "bun:test";
import { NoticeSchema } from "../host/types";
import { checkPassed, reviewing, runningCheck, uncheckedPush, unreviewedPush } from "./notices";

const CHECK = "bun run check";
const TREE = "1a2b3c4d5e";

test("a push that waits says what for, to the user with the tree, and to the Conductor with what a push that ran proves", () => {
  expect([
    runningCheck(CHECK, TREE),
    reviewing(TREE, undefined),
    reviewing(TREE, CHECK),
  ]).toMatchInlineSnapshot(`
    [
      {
        "label": "OMH ▸ running bun run check on 1a2b3c4 before the push",
        "text": "OMH held this push and started running bun run check: the push runs only if it passes.",
      },
      {
        "label": "OMH ▸ Professor Snape (Critic) is reading 1a2b3c4 before the push",
        "text": "OMH held this push and started the Critic's review of its commit: the push runs only if the review finds nothing that blocks it.",
      },
      {
        "label": "OMH ▸ running bun run check while Professor Snape (Critic) reads 1a2b3c4 before the push",
        "text": "OMH held this push and started running bun run check and the Critic's review of its commit: the push runs only if the check passes and the review finds nothing that blocks it.",
      },
    ]
  `);
});

test("a check that passed is told with the tree that it speaks for, and not that the push went out", () => {
  expect(checkPassed({ command: CHECK, tree: TREE })).toMatchInlineSnapshot(`
    {
      "label": "OMH ✓ bun run check passed on 1a2b3c4",
      "text": "OMH held this push while it ran the check. bun run check passed.",
    }
  `);
});

test("a check that OMH was not allowed to run leaves the push to the user", () => {
  expect(uncheckedPush({ kind: "refused", check: CHECK })).toMatchInlineSnapshot(`
    {
      "label": "OMH ! not allowed to run bun run check before the push",
      "text": "OMH was not allowed to run bun run check, so no check speaks for this push. It runs only if the user says so.",
    }
  `);
});

test("a check that passed while files changed beside it leaves the push to the user", () => {
  expect(
    uncheckedPush({ kind: "moved", check: CHECK, tree: TREE, files: ["dev.log"] })
  ).toMatchInlineSnapshot(`
    {
      "label": "OMH ! bun run check passed, but dev.log changed while it ran",
      "text": "bun run check passed, but dev.log changed while it ran, so no check speaks for this push. It runs only if the user says so.",
    }
  `);
});

test("a commit that nothing reviewed is told to the user, and to the Conductor, who is to pass it on", () => {
  expect(unreviewedPush(TREE)).toMatchInlineSnapshot(`
    {
      "label": "OMH ! nothing reviewed 1a2b3c4",
      "text": "OMH: nothing reviewed the commit you're pushing, and this task gets no other review. Tell the user that nothing reviewed it.",
    }
  `);
});

test("a check of several lines, or a long one, fits in every label", () => {
  const long = `make \\\n  ${"x".repeat(80)}`;
  for (const notice of [
    runningCheck(long, TREE),
    reviewing(TREE, long),
    checkPassed({ command: long, tree: TREE }),
    uncheckedPush({ kind: "refused", check: long }),
    uncheckedPush({ kind: "moved", check: long, tree: TREE, files: [] }),
  ]) {
    expect(NoticeSchema.parse(notice)).toEqual(notice);
    expect(notice.label).toContain(`make \\ ${"x".repeat(52)}…`);
  }
});
