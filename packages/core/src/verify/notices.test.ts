import { describe, expect, test } from "bun:test";
import type { QuestState, Receipt } from "../graph/quest";
import type { Event, Join } from "../graph/types";
import { NoticeSchema, QuestionSchema } from "../host/types";
import { configOf, joinFacts, questState, stopFacts } from "../testing";
import { createEscalation, createNotices, unhashable } from "./notices";

const TREE = "1a2b3c4d5e6f";
const notices = createNotices(configOf());
const escalation = createEscalation(configOf());

const idle: Event = { on: "idle", stop: stopFacts({ tree: TREE }) };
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
const lines = (count: number) =>
  `${Array.from({ length: count }, (_, i) => `line ${i + 1}`).join("\n")}\n`;
const failed = (overrides: Partial<Receipt> = {}) => receipt({ exit: 1, ...overrides });
const round = (fix: number, overrides: Partial<QuestState> = {}) =>
  questState({ attempts: { fix }, ...overrides });

describe("verifying", () => {
  test("names the tree", () => {
    expect(notices.verifying(questState(), idle)).toMatchInlineSnapshot(`
      {
        "label": "OMH ▸ verifying 1a2b3c4",
        "text": "OMH started verifying tree 1a2b3c4.",
      }
    `);
  });

  test("says nothing when the tree has passed, since there is no wait", () => {
    const after = (held: Receipt) => notices.verifying(questState({ receipts: [held] }), idle);
    expect(after(receipt({ by: "agent" }))).toBeUndefined();
    expect(after(receipt({ by: "omh" }))).toBeUndefined();

    const said = notices.verifying(questState(), idle);
    expect(after(failed())).toEqual(said);
    expect(after(receipt({ tree: "another" }))).toEqual(said);
  });
});

describe("green", () => {
  test("on the Conductor's own run is quiet, and gives the result only", () => {
    const s = questState({ receipts: [receipt({ by: "agent" })] });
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

  test("on a run of under half a second says 1s, not 0s", () => {
    const s = questState({ receipts: [receipt({ ms: 400 })] });
    expect(notices.green(s, joined()).text).toEndWith("(ran once, 1s)");
  });

  test("with no check it can run, says so, and what to write", () => {
    expect(notices.green(questState(), joined({ check: "unverified" }))).toMatchInlineSnapshot(`
      {
        "label": "OMH ! no check it can run, so 1a2b3c4 is unverified",
        "text": "OMH ! no check it can run, so 1a2b3c4 is unverified · Tell the user no check ran. For one that OMH can run, they set OMH's \`check\` option, or give AGENTS.md a Checks section with one command in a shell block, alone, as in \`npm test\`, or several joined by \`&&\` · Push or open a PR if the user asked for one; otherwise tell them it's ready.",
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

  test("keeps the last 40 lines of a long output", () => {
    const s = round(3, { receipts: [failed({ tail: lines(60) })] });
    const { text } = notices.red(s, joined({ check: "fail" }));

    expect(text.split("\n").filter((line) => line.startsWith("line "))).toEqual(
      lines(60).trimEnd().split("\n").slice(-40)
    );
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
  const red = { tree: TREE, check: "fail", toolCalls: 0 } as const;
  const asked = (overrides: Partial<QuestState>) =>
    escalation(questState({ lastJoin: red, ...overrides }));

  test("says how many rounds are spent, how the check fails and what Keep fixing buys", () => {
    const question = asked({
      attempts: { fix: 3 },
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
      "Still red after 3 fix rounds.

      bun run check failed on 1a2b3c4:

      (fail) adds
      1 fail

      Keep fixing allows up to 3 more rounds, fewer if a failure repeats."
      ,
      }
    `);
    expect(QuestionSchema.parse(question)).toEqual(question);
  });

  test("keeps the last 20 lines of a long output", () => {
    const { text } = asked({
      attempts: { fix: 1 },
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
  const s = round(1, { receipts: [failed({ command })] });
  const said = [
    notices.verifying(s, idle),
    notices.green(questState({ receipts: [receipt({ command })] }), joined()),
    notices.red(s, joined({ check: "fail" })),
    notices.step(s, joined()),
    unhashable("a\nb"),
  ];
  for (const notice of said) expect(notice).toEqual(NoticeSchema.parse(notice));
});
