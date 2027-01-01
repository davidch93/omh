// What becomes of work after a quest's end (#197): the whole plugin on the fake host, with real `git`
// and a real check, as one stop, prompt or push hands that work to a next quest.
import { describe, expect, test } from "bun:test";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENT } from "../host/types";
import {
  asked,
  callsTo,
  conductorIdle,
  type FakeScripts,
  linkedWorktree,
  questOf,
  ran,
  rowsOf,
  shExec,
  shell,
  startOmh,
  treeOf,
  userPrompt,
} from "../testing";
import type { TraceRow } from "../trace/rows";

const CHECK = "test ! -e red.ts";
const EDITED = { exitCode: null, output: "", ms: null };

/** What a row says of its quest, for the rows that tell where work went. */
function told(row: TraceRow): string[] {
  const { quest } = row;
  if (row.kind === "start") return [`${quest} starts`];
  if (row.kind === "done") return [`${quest} ends: ${row.outcome}`];
  if (row.kind === "review") return [`${quest} read`];
  if (row.kind === "ship") return [`${quest} pushed: ${row.verdict}`];
  return [];
}

/** A quest at `build` that has done nothing yet, in a repo whose one commit a remote has. */
async function begun(script: FakeScripts = {}, options: object = {}) {
  const omh = await startOmh({
    options: { check: CHECK, ...options },
    script: {
      exec: shExec,
      ask: () => ({ kind: "option", id: "push" }),
      createHelper: () => ({ submits: [{ defects: [] }] }),
      ...script,
    },
  });
  const { driver, repo } = omh;
  let edits = 0;
  /** With no tool call, as the user or a script in the background does it. */
  const write = (file: string) => writeFile(join(repo.path, file), `// ${++edits}\n`);
  const sh = (line: string) => ran(omh, shell(omh, line));
  const add = async (file = "-A") => {
    await repo.git("add", file);
    await repo.git("commit", "-qm", "change");
  };
  const publish = () => repo.git("update-ref", "refs/remotes/origin/main", "HEAD");
  const actions = {
    write,
    sh,
    publish,
    /** The Conductor writes `file` by a shell line. */
    async work(file: string) {
      await write(file);
      await sh(`./generate ${file}`);
    },
    async commit(file?: string) {
      await add(file);
      await sh("git commit -am change");
    },
    async push(line = "git push") {
      const outcome = await sh(line);
      if (outcome.kind === "allowed") await publish();
      return outcome;
    },
    /** A pull of `file`, which others merged. */
    async pull(file: string) {
      await write(file);
      await add(file);
      await publish();
      await sh("git pull");
    },
    say: (text: string, agent: string = AGENT.conductor) =>
      driver.emitUserPrompt(userPrompt(text, { agent })),
    stop: (shells: string[] = [], reports = 0) =>
      driver.emitIdle(conductorIdle({ background: { reports, shells } })),
  };
  /** What the user said, in each review's brief. */
  const briefs = () =>
    callsTo(omh, "createHelper").map(({ args: [{ prompt }] }) => {
      const [words = ""] = prompt.split("## The project's check");
      return [...words.matchAll(/<(?:ask|follow-up|answer|earlier-prompt)>\n(.*)\n/g)].map(
        ([, said]) => said
      );
    });
  await write("a.ts");
  await add();
  await publish();
  await actions.say("Add an export");
  return {
    ...omh,
    ...actions,
    briefs,
    runs: () => callsTo(omh, "exec").length,
    story: async () => (await omh.rows()).flatMap(told),
  };
}
type Begun = Awaited<ReturnType<typeof begun>>;

/** The quest ended with no change, beside a shell. */
async function unchanged(...how: Parameters<typeof begun>): Promise<Begun> {
  const omh = await begun(...how);
  await omh.stop(["gh run watch"]);
  expect(await questOf(omh)).toMatchObject({ node: "done", outcome: "no-change" });
  return omh;
}

/** The quest is at `ready` with its work committed. */
async function green(...how: Parameters<typeof begun>): Promise<Begun> {
  const omh = await begun(...how);
  await omh.work("b.ts");
  await omh.commit();
  await omh.stop();
  expect(await questOf(omh)).toMatchObject({ node: "ready" });
  return omh;
}

/** A push from `ready` ended the quest in the middle of a turn. */
async function pushed(...how: Parameters<typeof begun>): Promise<Begun> {
  const omh = await green(...how);
  await omh.push();
  expect(await questOf(omh)).toMatchObject({ node: "done", outcome: "shipped" });
  return omh;
}

describe("a stop checks what the Conductor broke, and sends the red back in the next quest", () => {
  const RED = { quest: 2, node: "build", attempts: { fix: 1 } };

  test.each([
    ["after a stop with no change, once a shell's end woke it", unchanged],
    ["after a push that ended the quest", pushed],
  ])("%s", async (_, ended) => {
    await using omh = await ended();
    const before = omh.runs();
    await omh.work("red.ts");
    await omh.stop();

    expect(await questOf(omh)).toMatchObject({ ...RED, ask: "Add an export" });
    expect(omh.runs()).toBe(before + 1);
  });

  test.each([
    ["the shell that it left running", ["./generate"], 0],
    ["the subagent that it waits for", [], 1],
  ])("also when %s did that, and it ran no tool since", async (_, shells, reports) => {
    await using omh = await pushed();
    await omh.sh("start it");
    await omh.stop(shells, reports);
    await omh.write("red.ts");
    await omh.stop();

    expect(await questOf(omh)).toMatchObject(RED);
  });

  test("also when a call sent beside the push did that, and ended before it", async () => {
    await using omh = await green();
    const push = shell(omh, "git push");
    const edit = shell(omh, "", { tool: "edit", kind: "edit", paths: ["red.ts"], step: push.step });
    await omh.driver.emitToolBefore(push);
    await omh.driver.emitToolBefore(edit);
    await omh.write("red.ts");
    await omh.driver.emitToolAfter(edit, EDITED);
    await omh.driver.emitToolAfter(push, { exitCode: 0, output: "", ms: 1 });
    await omh.stop();

    expect(await questOf(omh)).toMatchObject(RED);
  });

  test.each([
    ["at `done`", unchanged],
    ["at `ready`", green],
  ])("also when the user typed a question first, %s", async (_, rested) => {
    await using omh = await rested();
    await omh.work("red.ts");
    await omh.say("How long will it take?");
    await omh.stop();

    expect(await questOf(omh)).toMatchObject({ ...RED, ask: "How long will it take?" });
  });

  test("also when the user turned to the plan agent first", async () => {
    await using omh = await green();
    await omh.work("red.ts");
    await omh.say("Plan the import", AGENT.plan);
    await omh.say("Go ahead");
    await omh.stop();

    expect(await questOf(omh)).toMatchObject({ ...RED, ask: "Plan the import" });
  });
});

describe("a push after the quest's end is judged and read in the next quest, which ends as shipped", () => {
  test("once a shell's end woke the Conductor", async () => {
    await using omh = await unchanged();
    await omh.work("b.ts");
    await omh.commit();
    await omh.push();
    await omh.stop();

    expect(await omh.story()).toEqual([
      "1 starts",
      "1 ends: no-change",
      "2 starts",
      "2 read",
      "2 pushed: ok",
      "2 ends: shipped",
    ]);
  });

  test("also of work that was there at the stop, and is only committed since", async () => {
    await using omh = await begun();
    await omh.write("notes.md");
    await omh.say("Any news?", AGENT.plan);
    await omh.say("Go on");
    await omh.stop(["gh run watch"]);
    await omh.commit();
    await omh.push();

    expect((await omh.story()).slice(-4)).toEqual([
      "2 ends: no-change",
      "3 starts",
      "3 read",
      "3 pushed: ok",
    ]);
  });

  test.each([
    ["", [], "Add an export"],
    [", in the quest of a prompt held then", ["Push it, then the rest"], "Push it, then the rest"],
  ])("also of a file that the last push left out%s", async (_, prompts, ask) => {
    await using omh = await begun();
    await omh.work("b.ts");
    await omh.work("left-out.ts");
    await omh.stop();
    for (const prompt of prompts) await omh.say(prompt);
    await omh.commit("b.ts");
    expect(await omh.push()).toMatchObject({ kind: "refused" });
    expect(await omh.push()).toEqual({ kind: "allowed" });
    await omh.commit();
    await omh.push();
    await omh.stop();

    expect((await omh.story()).slice(-5)).toEqual([
      "1 ends: shipped",
      "2 starts",
      "2 read",
      "2 pushed: ok",
      "2 ends: shipped",
    ]);
    expect(await questOf(omh)).toMatchObject({ ask });
  });

  test("in the turn that pushed before, with the ask and each follow-up once", async () => {
    await using omh = await begun();
    await omh.say("Leave CSV out");
    await omh.work("b.ts");
    await omh.commit();
    await omh.stop();
    await omh.push();
    await asked(omh, "Fix the minor one too?", "Yes, but keep the flag");
    await omh.work("b.ts");
    await omh.commit();
    await omh.push();
    await omh.stop();

    expect((await omh.story()).slice(-5)).toEqual([
      "1 ends: shipped",
      "2 starts",
      "2 read",
      "2 pushed: ok",
      "2 ends: shipped",
    ]);
    const first = ["Add an export", "Leave CSV out"];
    expect(omh.briefs()).toEqual([first, [...first, "Yes, but keep the flag"]]);
  });

  test("with what the user said in earlier quests, as long as nothing went out", async () => {
    await using omh = await unchanged();
    await omh.say("Leave CSV out");
    await omh.stop(["gh run watch"]);
    await omh.work("b.ts");
    await omh.commit();
    await omh.push();

    expect(omh.briefs()).toEqual([["Add an export", "Leave CSV out"]]);
  });
});

test("the trace gives a quest that goes on with no prompt its round, and no other", async () => {
  await using omh = await pushed();
  await omh.work("b.ts");
  await omh.commit();
  await omh.stop();
  await omh.push();
  await omh.work("b.ts");
  await omh.commit();
  await omh.push();
  await omh.stop();
  await omh.say("Add an import");
  await omh.work("b.ts");
  await omh.stop();
  // Held at `ready` until the work on it begins.
  await omh.say("And a test");
  await omh.work("b.test.ts");
  await omh.stop();
  await omh.commit();
  await omh.push();
  await omh.work("b.test.ts");
  await omh.stop();

  const starts = await rowsOf(omh, "start");
  expect(starts.map((row) => [row.quest, row.round])).toEqual([
    [1, undefined],
    // One from the stop, and one from the push.
    [2, 1],
    [3, 2],
    [4, undefined],
    [5, undefined],
    // A prompt gives the rounds back.
    [6, 1],
  ]);
});

test("told to fix what each review lists, the Conductor ends after `fix.maxRounds` more quests, and a prompt gives them back", async () => {
  const minor = { path: "a.ts", line: 1, severity: "minor", why: "Names the old flag." };
  const lists = { createHelper: () => ({ submits: [{ defects: [minor] }] }) };
  await using omh = await begun(lists, { fix: { maxRounds: 2 } });
  /** Works, stops, and pushes on OMH's notice. Resolves to whether that stop was verified. */
  const round = async () => {
    const before = omh.runs();
    await omh.work("b.ts");
    await omh.commit();
    await omh.stop();
    if (omh.runs() === before) return false;
    await omh.push();
    return true;
  };
  const rounds = async () => {
    let count = 0;
    while (count < 9 && (await round())) count++;
    return count;
  };

  expect(await rounds()).toBe(3);
  expect(await questOf(omh)).toMatchObject({ quest: 2, node: "done", reopened: 2 });
  expect(await omh.push()).toEqual({ kind: "allowed" });
  expect((await omh.story()).slice(-2)).toEqual(["2 read", "2 pushed: ok"]);

  await omh.say("Go on");
  expect(await rounds()).toBe(3);
  // The minor defects send one push back for each prompt, however often the work goes on.
  const refused = (await omh.story()).filter((line) => line.endsWith("pushed: refused"));
  expect(refused).toEqual(["1 pushed: refused", "3 pushed: refused"]);
});

test.each([
  ["fixed", true],
  ["left as they were", false],
])(
  "a prompt beside the Conductor's own run of the check, after a push with its minor defects %s, gets a quest and reviews of its own",
  async (_, fixed) => {
    const minor = { path: "b.ts", line: 1, severity: "minor", why: "Names the old flag." };
    const finds: FakeScripts = { createHelper: () => ({ submits: [{ defects: [minor] }] }) };
    const nothing: FakeScripts = { createHelper: () => ({ submits: [{ defects: [] }] }) };
    await using omh = await begun(finds);
    const work = async () => {
      await omh.work("b.ts");
      await omh.commit();
    };
    await work();
    expect(await omh.push()).toMatchObject({ kind: "refused" });
    Object.assign(omh.driver.script, nothing);
    if (fixed) await work();
    expect(await omh.push()).toEqual({ kind: "allowed" });
    await work();
    await omh.stop([CHECK]);

    await omh.say("Add another");
    Object.assign(omh.driver.script, finds);
    const edit = shell(omh, "", { tool: "edit", kind: "edit", paths: ["b.ts"] });
    await omh.driver.emitToolAfter(edit, EDITED);
    await work();

    expect(await omh.push()).toMatchObject({ kind: "refused" });
    expect(await questOf(omh)).toMatchObject({ quest: 2, ask: "Add another" });
    expect((await questOf(omh)).reviews).toHaveLength(1);
  }
);

test("what the Conductor does past those rounds is checked once the user is back", async () => {
  await using omh = await unchanged({}, { fix: { maxRounds: 0 } });
  await omh.work("red.ts");
  await omh.stop();
  expect(await questOf(omh)).toMatchObject({ quest: 1, node: "done" });

  await omh.say("Any news?");
  await omh.stop();
  expect(await questOf(omh)).toMatchObject({ quest: 2, node: "ask" });
});

test("after the user's stop nothing goes on, nor does their next question bring the red back", async () => {
  const stop = () => ({ kind: "option", id: "stop" }) as const;
  await using omh = await begun({ ask: stop }, { fix: { maxRounds: 1 } });
  for (const _ of ["the first red", "the same again"]) {
    await omh.work("red.ts");
    await omh.stop();
  }
  expect(await questOf(omh)).toMatchObject({ node: "done", outcome: "abandoned" });
  const before = omh.runs();
  await omh.work("b.ts");
  await omh.stop();
  expect(await questOf(omh)).toMatchObject({ quest: 1, node: "done" });

  await omh.say("What is left?");
  await omh.stop();
  expect(await questOf(omh)).toMatchObject({ quest: 2, outcome: "no-change" });
  expect(omh.runs()).toBe(before);
});

describe("no quest starts, and no check runs", () => {
  test.each([
    ["a read", (omh: Begun) => omh.sh("git log")],
    ["a pull of what others merged", (omh: Begun) => omh.pull("red.ts")],
    ["a PR for what was pushed", (omh: Begun) => omh.push("gh pr create --fill")],
  ])("after %s, with a dev server running too", async (_, act) => {
    await using omh = await pushed();
    const before = omh.runs();
    await act(omh);
    await omh.stop(["npm run dev"]);
    await act(omh);
    await omh.stop(["npm run dev"]);
    await omh.stop();

    expect(await questOf(omh)).toMatchObject({ quest: 1, node: "done" });
    expect(omh.runs()).toBe(before);
  });

  test("after a pull beside a file from before the ask, such as the user's notes", async () => {
    await using omh = await begun();
    await omh.write("notes.md");
    await omh.say("Add an import", AGENT.plan);
    await omh.say("Go ahead");
    await omh.work("b.ts");
    await omh.commit("b.ts");
    await omh.stop();
    await omh.push();
    const before = omh.runs();
    await omh.pull("red.ts");
    await omh.stop();

    expect(await questOf(omh)).toMatchObject({ quest: 2, node: "done", outcome: "shipped" });
    expect(omh.runs()).toBe(before);
  });

  test("after a PR for a push that left a file out", async () => {
    await using omh = await begun();
    await omh.work("b.ts");
    await omh.commit();
    await omh.work("left-out.ts");
    await omh.stop();
    expect(await omh.push()).toMatchObject({ kind: "refused" });
    expect(await omh.push()).toEqual({ kind: "allowed" });
    await omh.push("gh pr create --fill");
    await omh.stop();

    expect(await questOf(omh)).toMatchObject({ quest: 1, node: "done" });
  });

  test("for a tree that git can't hash, whose fault is the ended quest's", async () => {
    await using omh = await pushed();
    // An untracked repo with no commit, which git refuses to add.
    await omh.repo.git("init", "-q", "nested");
    await omh.sh("git init nested");
    await omh.stop();
    expect(await questOf(omh)).toMatchObject({ quest: 1, node: "done" });
    expect((await omh.rows()).at(-1)).toMatchObject({ kind: "fault", quest: 1, node: "done" });

    await rm(join(omh.repo.path, "nested"), { recursive: true });
    await omh.work("red.ts");
    await omh.stop();
    expect(await questOf(omh)).toMatchObject({ quest: 2, node: "build" });
  });

  test("for a quest that v0.4.0 left at `done`, until the next prompt", async () => {
    await using omh = await begun();
    const runs = join(omh.repo.path, ".git", "omh", "runs");
    await mkdir(runs, { recursive: true });
    await copyFile(join(import.meta.dir, "fixture", "v0.4.0-done.json"), join(runs, "s1.json"));
    expect(await questOf(omh)).toMatchObject({ ask: "Add b", node: "done" });
    await omh.work("red.ts");
    await omh.stop();
    expect(await questOf(omh)).toMatchObject({ quest: 1, node: "done" });
    expect(omh.runs()).toBe(0);

    await omh.say("Go on");
    expect(await questOf(omh)).toMatchObject({ quest: 2, node: "build" });
  });
});

describe("what the user edits before their next prompt is none of its quest's work", () => {
  test.each([
    ["a stop with no change", unchanged, [], []],
    ["a read after that", unchanged, ["git log"], []],
    ["a read past the rounds", () => unchanged({}, { fix: { maxRounds: 0 } }), ["git log"], []],
    ["a push", pushed, [], []],
    ["a push and its PR", pushed, ["gh pr create --fill"], []],
    ["a green", green, [], []],
    ["a green and a read", green, ["git log"], []],
    ["a green and a read, beside a dev server", green, ["git log"], ["npm run dev"]],
  ])("after %s, once the Conductor has stopped", async (_, rested, lines, shells) => {
    await using omh = await rested();
    for (const line of lines) await omh.sh(line);
    await omh.stop(shells);
    const before = omh.runs();
    await omh.write("red.ts");
    const theirs = await treeOf(omh.repo.path);

    await omh.say("How does the export work?");
    const { startTree, held } = await questOf(omh);
    expect(held?.tree ?? startTree).toBe(theirs);
    await omh.sh("git log");
    await omh.stop(shells);
    expect(omh.runs()).toBe(before);
  });
});

test("a push from another worktree, and then its PR, start no quest and have nothing here checked", async () => {
  await using omh = await unchanged();
  await omh.write("red.ts");
  await omh.say("Do it in a new worktree, and push");
  await using other = await linkedWorktree(omh.repo);
  const there = (line: string) => omh.sh(`cd ${other.path} && ${line}`);
  await writeFile(join(other.path, "a.ts"), "// there\n");
  await other.git("commit", "-qam", "change");
  expect(await there("git push")).toMatchObject({ kind: "refused" });
  expect(await there("git push")).toEqual({ kind: "allowed" });
  await omh.stop(["gh run watch"]);

  expect(await there("gh pr create --fill")).toEqual({ kind: "allowed" });
  await omh.stop();

  expect(await questOf(omh)).toMatchObject({ quest: 2, node: "done", outcome: "shipped" });
  expect(omh.runs()).toBe(0);
});
