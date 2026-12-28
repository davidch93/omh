import { expect, test } from "bun:test";
import type { Review } from "../graph/quest";
import { NoticeSchema } from "../host/types";
import { defectLines, reviewNotice } from "./notices";

const TREE = "1a2b3c4d5e";

const review = (verdict: Review["verdict"], defects: Review["defects"] = []): Review => ({
  tree: TREE,
  verdict,
  defects,
});

const blocking = {
  path: "src/a.ts",
  line: 3,
  severity: "blocking",
  why: "Loses\n a row.",
} as const;
const minor = {
  path: "README.md",
  line: 12,
  severity: "minor",
  why: "Names the old flag.",
} as const;
/** Listed first, though neither its path nor its line sorts first. */
const worse = {
  path: "src/b.ts",
  line: 40,
  severity: "minor",
  why: "Prints a failed write and goes on.",
} as const;

test("a defect is one line, under its severity", () => {
  const held = review("fix", [minor, blocking]);

  expect(defectLines(held, "blocking")).toEqual(["src/a.ts:3 Loses a row."]);
  expect(defectLines(held, "minor")).toEqual(["README.md:12 Names the old flag."]);
});

test("minor defects are listed for the Conductor in the Critic's order, and counted for the user", () => {
  expect(reviewNotice(review("ship", [minor]), undefined)).toMatchInlineSnapshot(`
    {
      "label": "OMH ✓ Professor Snape (Critic) read 1a2b3c4 and found nothing that blocks it, and 1 minor defect",
      "text": 
    "OMH held this push while the Critic read its commit. The Critic is done, and found nothing that blocks it, and 1 minor defect:
    - README.md:12 Names the old flag.

    Tell the user about it, and don't fix it unless they ask."
    ,
    }
  `);
  expect(reviewNotice(review("ship", [worse, minor]), undefined)).toMatchInlineSnapshot(`
    {
      "label": "OMH ✓ Professor Snape (Critic) read 1a2b3c4 and found nothing that blocks it, and 2 minor defects",
      "text": 
    "OMH held this push while the Critic read its commit. The Critic is done, and found nothing that blocks it, and 2 minor defects:
    - src/b.ts:40 Prints a failed write and goes on.
    - README.md:12 Names the old flag.

    Tell the user about them, and fix none unless they ask."
    ,
    }
  `);
});

test("beside a blocking defect, minor ones are listed alone, with the same rule: the refusal has the rest", () => {
  expect(reviewNotice(review("fix", [blocking, minor]), undefined)).toMatchInlineSnapshot(`
    {
      "label": "OMH ✗ Professor Snape (Critic) read 1a2b3c4 and found 1 blocking defect and 1 minor defect",
      "text": 
    "OMH: the Critic also found 1 minor defect in the commit you're pushing:
    - README.md:12 Names the old flag.

    Tell the user about it, and don't fix it unless they ask."
    ,
    }
  `);
  expect(
    reviewNotice(review("fix", [worse, blocking, blocking, minor]), undefined)
  ).toMatchInlineSnapshot(`
    {
      "label": "OMH ✗ Professor Snape (Critic) read 1a2b3c4 and found 2 blocking defects and 2 minor defects",
      "text": 
    "OMH: the Critic also found 2 minor defects in the commit you're pushing:
    - src/b.ts:40 Prints a failed write and goes on.
    - README.md:12 Names the old flag.

    Tell the user about them, and fix none unless they ask."
    ,
    }
  `);
});

test("minor defects to fix first come with that, and the user's line says so", () => {
  const toFix = (one: Review) => reviewNotice({ ...one, fixMinors: true }, undefined);

  expect(toFix(review("ship", [worse, minor]))).toMatchInlineSnapshot(`
    {
      "label": "OMH ✗ Professor Snape (Critic) read 1a2b3c4 and found 2 minor defects to fix first",
      "text": 
    "OMH held this push while the Critic read its commit. The Critic is done, and found nothing that blocks it, and 2 minor defects:
    - src/b.ts:40 Prints a failed write and goes on.
    - README.md:12 Names the old flag.

    Before the push goes out, fix what is worth fixing and within the task. Leave the rest, and tell the user what and why."
    ,
    }
  `);
  expect(toFix(review("fix", [blocking, minor]))).toMatchInlineSnapshot(`
    {
      "label": "OMH ✗ Professor Snape (Critic) read 1a2b3c4 and found 1 blocking defect and 1 minor defect",
      "text": 
    "OMH: the Critic also found 1 minor defect in the commit you're pushing:
    - README.md:12 Names the old flag.

    Before the push goes out, fix what is worth fixing and within the task. Leave the rest, and tell the user what and why."
    ,
    }
  `);
});

test("a review that did not come back says why, and that the push is judged without it", () => {
  expect(reviewNotice(review("error"), "it ran past 360000 ms")).toMatchInlineSnapshot(`
    {
      "label": "OMH ! no review of 1a2b3c4: it ran past 360000 ms",
      "text": "OMH: the Critic's review of the commit you're pushing did not come back: it ran past 360000 ms. The push is judged without it. Tell the user it got no review.",
    }
  `);
  const long = reviewNotice(review("error"), `no such model\n${"x".repeat(300)}`);
  expect(NoticeSchema.safeParse(long).success).toBe(true);
});

test("a review that finds nothing says so, and that the push was held for it", () => {
  expect(reviewNotice(review("ship"), undefined)).toMatchInlineSnapshot(`
    {
      "label": "OMH ✓ Professor Snape (Critic) read 1a2b3c4 and found nothing that blocks it",
      "text": "OMH held this push while the Critic read its commit. The Critic is done, and found nothing that blocks it.",
    }
  `);
});

test("a review with blocking defects alone posts nothing: the refusal says it all", () => {
  expect(reviewNotice(review("fix", [blocking]), undefined)).toBeUndefined();
});
