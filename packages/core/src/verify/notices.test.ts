import { describe, expect, test } from "bun:test";
import type { Defect, QuestState, Receipt, Review } from "../graph/quest";
import type { Event, Join, StopFacts } from "../graph/types";
import { NoticeSchema, QuestionSchema } from "../host/types";
import { configOf, joinFacts, questState, stopFacts } from "../testing";
import { createEscalation, createNotices, unhashable } from "./notices";

const TREE = "1a2b3c4d5e6f";
const notices = createNotices(configOf());
const escalation = createEscalation(configOf());

const idle = (stop: Partial<StopFacts> = {}): Event => ({
  on: "idle",
  stop: stopFacts({ tree: TREE, ...stop }),
});
const joined = (join: Partial<Join> = {}): Event => ({
  on: "joined",
  join: joinFacts({ tree: TREE, ...join }),
});
const receipt = (overrides: Partial<Receipt> = {}): Receipt => ({
  command: "bun run check",
  exit: 0,
  tree: TREE,
  tail: "",
  ms: 112_000,
  at: 0,
  by: "omh",
  ...overrides,
});
const defects = (count: number, severity: Defect["severity"]): Defect[] =>
  Array.from({ length: count }, (_, i) => ({
    path: `src/${severity}.ts`,
    line: i + 1,
    severity,
    why: `reason ${i + 1}\nover two lines`,
  }));
const review = (verdict: Review["verdict"], found: Defect[] = []): Review => ({
  tree: TREE,
  verdict,
  defects: found,
});
const lines = (count: number) =>
  `${Array.from({ length: count }, (_, i) => `line ${i + 1}`).join("\n")}\n`;
const failed = (overrides: Partial<Receipt> = {}) => receipt({ exit: 1, ...overrides });
const round = (fix: number, overrides: Partial<QuestState> = {}) =>
  questState({ attempts: { fix, diagnosed: false }, ...overrides });

describe("verifying", () => {
  test("names the tree", () => {
    expect(notices.verifying(questState(), idle())).toMatchInlineSnapshot(`
      {
        "label": "OMH ▸ verifying 1a2b3c4",
        "text": "OMH started verifying tree 1a2b3c4.",
      }
    `);
  });

  test("names the Critic when a review is due", () => {
    const notice = notices.verifying(questState(), idle({ needsReview: true }));
    expect(notice?.label).toMatchInlineSnapshot(`"OMH ▸ verifying 1a2b3c4 with the Critic"`);
  });

  test("says nothing when the tree has passed and no review is due, since there is no wait", () => {
    const after = (held: Receipt, stop: Partial<StopFacts> = {}) =>
      notices.verifying(questState({ receipts: [held] }), idle(stop));
    expect(after(receipt({ by: "agent" }))).toBeUndefined();
    expect(after(receipt({ by: "omh" }))).toBeUndefined();

    const said = notices.verifying(questState(), idle());
    expect(after(failed())).toEqual(said);
    expect(after(receipt({ tree: "another" }))).toEqual(said);
    expect(after(receipt(), { needsReview: true })?.label).toEndWith("with the Critic");
  });
});

describe("green", () => {
  test("on the Conductor's own run is quiet, gives the result only, and names the check without the pipe around it", () => {
    const command = "cd /Users/me/a/long/way/down/to/the/project && bun run check 2>&1 | tail -40";
    const s = questState({ receipts: [receipt({ by: "agent", command })] });
    expect(notices.green(s, joined())).toMatchInlineSnapshot(`
      {
        "label": "OMH ✓ bun run check passed on 1a2b3c4",
        "quiet": true,
        "text": "OMH ✓ bun run check passed on 1a2b3c4 (your run, witnessed)",
      }
    `);
  });

  test("on OMH's run before the stop, as at a push, is quiet too, and says nothing of a push", () => {
    const s = questState({ receipts: [receipt()] });
    expect(notices.green(s, joined())).toMatchInlineSnapshot(`
      {
        "label": "OMH ✓ bun run check passed on 1a2b3c4",
        "quiet": true,
        "text": "OMH ✓ bun run check passed on 1a2b3c4 (ran once, 1m52s)",
      }
    `);
  });

  test("on OMH's run at the stop is not quiet, since the Conductor has not heard of it", () => {
    const s = questState({ receipts: [receipt()] });
    expect(notices.green(s, joined({ ranCheck: true }))).toMatchInlineSnapshot(`
      {
        "label": "OMH ✓ bun run check passed on 1a2b3c4",
        "text": "OMH ✓ bun run check passed on 1a2b3c4 (ran once, 1m52s) · Push or open a PR if the user asked for one; otherwise tell them it's ready.",
      }
    `);
  });

  test("is not quiet once a Critic ran, whatever its verdict", () => {
    const s = questState({ receipts: [receipt({ by: "agent" })], reviews: [review("ship")] });
    for (const critic of ["ship", "error"] as const) {
      const { quiet, text } = notices.green(s, joined({ critic }));
      expect(quiet).toBeUndefined();
      expect(text).toContain("(your run, witnessed) · Critic: ");
    }
  });

  test("on OMH's run with a Critic that shipped, says how long it ran and what it kept", () => {
    const s = questState({
      receipts: [receipt()],
      reviews: [review("ship", defects(2, "minor"))],
    });
    expect(notices.green(s, joined({ critic: "ship" }))).toMatchInlineSnapshot(`
      {
        "label": "OMH ✓ bun run check passed on 1a2b3c4 · Critic: ship, 2 minor (kept for the PR)",
        "text": "OMH ✓ bun run check passed on 1a2b3c4 (ran once, 1m52s) · Critic: ship, 2 minor (kept for the PR) · Push or open a PR if the user asked for one; otherwise tell them it's ready.",
      }
    `);
  });

  test("with a Critic that gave no verdict, says so", () => {
    const s = questState({ receipts: [receipt({ ms: 400 })], reviews: [review("error")] });
    expect(notices.green(s, joined({ critic: "error" })).text).toMatchInlineSnapshot(
      `"OMH ✓ bun run check passed on 1a2b3c4 (ran once, 1s) · Critic: no verdict · Push or open a PR if the user asked for one; otherwise tell them it's ready."`
    );
  });

  test("with no check, says so, hands the check back to the Conductor, and says how to add one", () => {
    expect(notices.green(questState(), joined({ check: "unverified" }))).toMatchInlineSnapshot(`
      {
        "label": "OMH ! no check found, so 1a2b3c4 is unverified",
        "text": "OMH ! no check found, so 1a2b3c4 is unverified · Run the project's own check now if it has one you haven't run. Tell the user OMH ran none: to add one, they set OMH's \`check\` option, or name the command in a Checks section of AGENTS.md · Push or open a PR if the user asked for one; otherwise tell them it's ready.",
      }
    `);
  });

  test("a pass recorded for no tree names no command", () => {
    expect(notices.green(questState(), joined()).label).toMatchInlineSnapshot(
      `"OMH ✓ the check passed on 1a2b3c4"`
    );
  });
});

describe("red", () => {
  test("a failing check carries the end of its output", () => {
    const s = round(1, { receipts: [failed({ tail: "src/a.test.ts:\n(fail) adds\n\n1 fail\n" })] });
    expect(notices.red(s, joined({ check: "fail" }))).toMatchInlineSnapshot(`
      {
        "label": "OMH ✗ round 1 of 3 · bun run check failed on 1a2b3c4",
        "text": 
      "OMH ✗ round 1 of 3 · bun run check failed on 1a2b3c4

      src/a.test.ts:
      (fail) adds

      1 fail

      Fix these, or tell the user why not."
      ,
      }
    `);
  });

  test("a Critic-only red names the check that passed, and the defects", () => {
    const s = round(2, {
      receipts: [receipt()],
      reviews: [review("fix", [...defects(1, "blocking"), ...defects(1, "minor")])],
    });
    expect(notices.red(s, joined({ critic: "fix" }))).toMatchInlineSnapshot(`
      {
        "label": "OMH ✗ round 2 of 3 · bun run check passed on 1a2b3c4 · Critic: fix, 1 blocking",
        "text": 
      "OMH ✗ round 2 of 3 · bun run check passed on 1a2b3c4 · Critic: fix, 1 blocking

      Blocking:
      - src/blocking.ts:1 reason 1 over two lines

      Fix these, or tell the user why not."
      ,
      }
    `);
  });

  test("a check that did not finish, with no output", () => {
    const s = round(1, { receipts: [receipt({ exit: null })] });
    expect(notices.red(s, joined({ check: "fail" }))).toMatchInlineSnapshot(`
      {
        "label": "OMH ✗ round 1 of 3 · bun run check did not finish on 1a2b3c4",
        "text": 
      "OMH ✗ round 1 of 3 · bun run check did not finish on 1a2b3c4

      (no output)

      Fix these, or tell the user why not."
      ,
      }
    `);
  });

  test("at worst, keeps the last 40 lines and 5 defects, under 60 lines in all", () => {
    const s = round(3, {
      receipts: [failed({ tail: lines(60) })],
      reviews: [review("fix", defects(7, "blocking"))],
    });
    const { text } = notices.red(s, joined({ check: "fail", critic: "fix" }));
    const all = text.split("\n");

    expect(all.length).toBeLessThan(60);
    expect(all.filter((line) => line.startsWith("line "))).toEqual(
      lines(60).trimEnd().split("\n").slice(-40)
    );
    expect(text.slice(text.indexOf("Blocking:"))).toMatchInlineSnapshot(`
      "Blocking:
      - src/blocking.ts:1 reason 1 over two lines
      - src/blocking.ts:2 reason 2 over two lines
      - src/blocking.ts:3 reason 3 over two lines
      - src/blocking.ts:4 reason 4 over two lines
      - src/blocking.ts:5 reason 5 over two lines
      +2 more

      Fix these, or tell the user why not."
    `);
  });
});

describe("step", () => {
  const plan = (...done: boolean[]): Partial<QuestState> => ({
    plan: {
      file: "/home/me/.opencode/plan/fix-login.md",
      inTree: false,
      steps: done.map((d, i) => ({ text: `Do part ${i + 1}\nof it`, done: d })),
      approved: true,
      stops: 1,
    },
  });

  test("names the step checked and the next one", () => {
    expect(notices.step(questState(plan(true, false, false)), joined())).toMatchInlineSnapshot(`
      {
        "label": "OMH ✓ step 1 of 3 checked",
        "text": "Step 1 checked ✓ · next: Do part 2 of it",
      }
    `);
  });

  test("with the first step not ticked, says so, whatever is ticked after it", () => {
    expect(notices.step(questState(plan(false, true)), joined())).toMatchInlineSnapshot(`
      {
        "label": "OMH ✓ checked, but step 1 of the plan is not ticked yet",
        "text": "Checked ✓ · step 1 of the plan is not ticked yet · next: Do part 1 of it",
      }
    `);
  });
});

describe("diagnosing", () => {
  test("the rounds are spent", () => {
    expect(notices.diagnosing(round(3), joined({ check: "fail" }))).toMatchInlineSnapshot(`
      {
        "label": "OMH ▸ Fix rounds spent: the Critic is diagnosing",
        "text": "Fix rounds spent: the Critic is diagnosing.",
      }
    `);
  });

  test("a failure repeated with rounds left", () => {
    expect(notices.diagnosing(round(1), joined({ check: "fail" })).text).toMatchInlineSnapshot(
      `"The same failure came back: the Critic is diagnosing."`
    );
  });
});

test("unhashable carries git's reason on one line, cut at 300 characters", () => {
  const reason = "error: 'nested/' does not have a commit checked out\nfatal: adding files failed";
  expect(unhashable(reason)).toMatchInlineSnapshot(`
    {
      "label": "OMH ! no tree hash: this stop is unverified",
      "text": "OMH could not hash the work tree, so it verified nothing at this stop: error: 'nested/' does not have a commit checked out fatal: adding files failed. Tell the user if you cannot fix it.",
    }
  `);
  expect(unhashable("x".repeat(400)).text).toContain(`: ${"x".repeat(299)}…. Tell`);
});

describe("the escalation question", () => {
  const red = { tree: TREE, check: "fail", critic: "skipped", toolCalls: 0 } as const;
  const asked = (overrides: Partial<QuestState>) =>
    escalation(questState({ lastJoin: red, ...overrides }));

  test("after a diagnosis, says what is spent, how it fails and what Keep fixing buys", () => {
    const question = asked({
      attempts: { fix: 3, diagnosed: true },
      receipts: [failed({ tail: "(fail) adds\n1 fail\n" })],
    });
    expect(question).toMatchInlineSnapshot(`
      {
        "options": [
          {
            "id": "continue",
            "label": "Keep fixing",
          },
          {
            "id": "stop",
            "label": "Stop here",
          },
        ],
        "text": 
      "Still red after 3 fix rounds, and the one diagnosis is spent.

      bun run check failed on 1a2b3c4:

      (fail) adds
      1 fail

      Keep fixing allows up to 3 more rounds, fewer if a failure repeats, and no second diagnosis."
      ,
      }
    `);
    expect(QuestionSchema.parse(question)).toEqual(question);
  });

  test("with no diagnosis, says nothing of one, and keeps the last 20 lines", () => {
    const { text } = asked({
      attempts: { fix: 1, diagnosed: false },
      receipts: [failed({ tail: lines(30) })],
    });
    expect(text.split("\n").filter((line) => line.startsWith("line "))).toEqual(
      lines(30).trimEnd().split("\n").slice(-20)
    );
    expect(text.replace(/(line \d+\n)+/, "…\n")).toMatchInlineSnapshot(`
      "Still red after 1 fix round.

      bun run check failed on 1a2b3c4:

      …

      Keep fixing allows up to 3 more rounds, fewer if a failure repeats."
    `);
  });

  test("when only the Critic is red, shows its blocking defects", () => {
    const { text } = asked({
      attempts: { fix: 3, diagnosed: true },
      receipts: [receipt()],
      reviews: [review("fix", defects(2, "blocking"))],
    });
    expect(text).toMatchInlineSnapshot(`
      "Still red after 3 fix rounds, and the one diagnosis is spent.

      Blocking:
      - src/blocking.ts:1 reason 1 over two lines
      - src/blocking.ts:2 reason 2 over two lines

      Keep fixing allows up to 3 more rounds, fewer if a failure repeats, and no second diagnosis."
    `);
  });
});

test("the red and green name a long command by its first 60 characters", () => {
  const command = `make ${"x".repeat(80)}`;
  const name = `make ${"x".repeat(54)}…`;
  const green = notices.green(questState({ receipts: [receipt({ command })] }), joined());
  const red = notices.red(round(1, { receipts: [failed({ command })] }), joined({ check: "fail" }));

  expect([...name]).toHaveLength(60);
  for (const said of [green.label, green.text]) expect(said).toContain(`✓ ${name} passed on`);
  for (const said of [red.label, red.text]) expect(said).toContain(`· ${name} failed on`);
});

test("every label is one line, whatever the check or the plan holds", () => {
  const command = "make \\\n  check";
  const s = round(1, { receipts: [failed({ command })], reviews: [review("fix")] });
  const said = [
    notices.verifying(s, idle({ needsReview: true })),
    notices.green(questState({ receipts: [receipt({ command })] }), joined()),
    notices.red(s, joined({ check: "fail", critic: "fix" })),
    notices.step(s, joined()),
    notices.diagnosing(s, joined()),
    unhashable("a\nb"),
  ];
  for (const notice of said) expect(notice).toEqual(NoticeSchema.parse(notice));
});
