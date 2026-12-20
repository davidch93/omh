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

test("a defect is one line, under its severity", () => {
  const held = review("fix", [minor, blocking]);

  expect(defectLines(held, "blocking")).toEqual(["src/a.ts:3 Loses a row."]);
  expect(defectLines(held, "minor")).toEqual(["README.md:12 Names the old flag."]);
});

test("minor defects are listed for the Conductor, and counted for the user", () => {
  expect(reviewNotice(review("ship", [minor]), undefined)).toMatchInlineSnapshot(`
    {
      "label": "OMH ✓ the Critic read 1a2b3c4 and found nothing that blocks it, and 1 minor defect",
      "text": 
    "OMH: the Critic read the commit you're pushing and found nothing that blocks it, and 1 minor defect:
    - README.md:12 Names the old flag.

    Tell the user about them, and fix none unless they ask: OMH reviews a quest once, so nothing would review the fix."
    ,
    }
  `);
  expect(reviewNotice(review("ship", [minor, minor]), undefined)?.label).toMatchInlineSnapshot(
    `"OMH ✓ the Critic read 1a2b3c4 and found nothing that blocks it, and 2 minor defects"`
  );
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

test("a review with no defect posts nothing, and one that blocks leaves it to the refusal", () => {
  expect(reviewNotice(review("ship"), undefined)).toBeUndefined();
  expect(reviewNotice(review("fix", [blocking, minor]), undefined)).toBeUndefined();
});
