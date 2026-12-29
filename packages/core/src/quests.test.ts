// Quests end to end: OMH's own features and pieces on the fake host, from the user's prompt to the
// push. A rule that one feature holds alone is tested beside that feature.
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CAST } from "@omh/assets";
import { AGENT } from "./host/types";
import {
  conductorIdle,
  type GitRepo,
  linkedWorktree,
  ran,
  type Started,
  shExec,
  shell,
  startOmh,
  treeOf,
  userPrompt,
} from "./testing";

/** The options of a test that pushes and isn't about the review. */
const CHECK_ALONE = { check: "bun run check", flags: { critic: false } };

type InRepo = Pick<Started, "repo">;

/** Commits the work tree as it is, so what a check said of it holds for the commit. */
async function commitAll({ repo }: InRepo): Promise<void> {
  await repo.git("add", "-A");
  await repo.git("commit", "-qm", "work");
}

/** Commits a new change, with all else in the work tree. */
async function commitWork(omh: InRepo): Promise<void> {
  await writeFile(join(omh.repo.path, "work.ts"), `// ${randomUUID()}\n`);
  await commitAll(omh);
}

/** A first commit, which the remote has too. */
async function published(omh: InRepo): Promise<void> {
  await commitWork(omh);
  await omh.repo.git("update-ref", "refs/remotes/origin/main", "HEAD");
}

test("with no options, OMH's own modules review a quest's change of one line before its first push", async () => {
  await using omh = await startOmh({
    script: { exec: () => ({ exitCode: 0 }), createHelper: () => ({ submits: [{ defects: [] }] }) },
  });
  const { driver, repo } = omh;
  await writeFile(join(repo.path, "AGENTS.md"), "## Checks\n\n```sh\nbun run check\n```\n");
  await published(omh);

  await driver.emitUserPrompt(userPrompt("Fix it, and push"));
  await commitWork(omh);
  expect(await ran(omh, shell(omh, "git push"))).toEqual({ kind: "allowed" });
  await driver.emitIdle(conductorIdle());

  expect((await omh.ctx.runner.read("s1"))?.node).toBe("done");
  const kinds = (await omh.rows()).map((row) => row.kind);
  expect(kinds.filter((kind) => ["review", "ship", "fault"].includes(kind))).toEqual([
    "review",
    "ship",
  ]);
});

test("`/ship for issue 42` in a new session has the Critic read the change against an ask that ends in what was typed", async () => {
  await using omh = await startOmh({
    options: { check: "bun run check" },
    script: { exec: () => ({ exitCode: 0 }), createHelper: () => ({ submits: [{ defects: [] }] }) },
  });
  const { driver } = omh;
  await published(omh);
  // By an earlier session, or the user.
  await commitWork(omh);

  await driver.emitCommand("ship", "for issue 42", userPrompt(""));
  expect(await ran(omh, shell(omh, "git push"))).toEqual({ kind: "allowed" });

  const briefs = driver.calls.flatMap((call) =>
    call.method === "createHelper" ? [call.args[0].prompt] : []
  );
  expect(briefs).toHaveLength(1);
  const [, ask = ""] = /<ask>\n([\s\S]*?)\n<\/ask>/.exec(briefs[0] ?? "") ?? [];
  expect(ask).toStartWith("Ship the work that is done here");
  expect(ask).toEndWith("for issue 42");
});

test("the user reads the Critic's character beside its role, where the Conductor and the trace have the role", async () => {
  const defect = { path: "a.ts", line: 1, why: "Loses a row." };
  const minor = { ...defect, severity: "minor" };
  const found = [[{ ...defect, severity: "blocking" }, minor], [minor]];
  await using omh = await startOmh({
    options: { check: "bun run check" },
    script: {
      exec: () => ({ exitCode: 0 }),
      createHelper: () => ({ submits: [{ defects: found.shift() }] }),
      ask: () => ({ kind: "text", text: "Not yet" }),
    },
  });
  const { driver } = omh;
  const push = () => ran(omh, shell(omh, "git push"));
  await published(omh);

  // A refusal over a defect, the user's no to the same commit, and the fix with a minor defect.
  await driver.emitUserPrompt(userPrompt("Fix it, and push"));
  await commitWork(omh);
  const refused = [await push(), await push()];
  await commitWork(omh);
  expect(await push()).toEqual({ kind: "allowed" });

  const naming = driver.shown.filter((text) => text.includes("Critic"));
  expect(naming.map((text) => text.replace(/\b[0-9a-f]{7}\b/g, "<tree>"))).toMatchInlineSnapshot(`
    [
      "OMH ▸ running bun run check while Professor Snape (Critic) reads <tree> before the push",
      "OMH ✗ Professor Snape (Critic) read <tree> and found 1 blocking defect and 1 minor defect",
      
    "Professor Snape (Critic) found 1 blocking defect in this commit:
    - a.ts:1 Loses a row.

    Headmaster Dumbledore (Conductor) gave no reason with this push.

    Push anyway?"
    ,
      "OMH ▸ running bun run check while Professor Snape (Critic) reads <tree> before the push",
      "OMH ✓ Professor Snape (Critic) read <tree> and found nothing that blocks it, and 1 minor defect",
    ]
  `);
  expect(refused).toEqual([
    { kind: "refused", reason: expect.stringMatching(/^OMH: the Critic read /) },
    { kind: "refused", reason: expect.stringMatching(/^OMH asked the user: The Critic found /) },
  ]);
  expect(JSON.stringify(await omh.rows())).not.toContain(CAST.critic.character);
});

test.each([
  "bun run check 2>&1 | tail -40",
  "sed -i s/8/21/ a.ts\nbun run check 2>&1 | grep -E 'ERROR|BUILD' | head -20",
])(
  "OMH's own pieces take a quest from prompt to ready on the Conductor's own %j, with one quiet notice and no run",
  async (command) => {
    await using omh = await startOmh({
      options: { check: "bun run check" },
    });
    const { driver, repo } = omh;
    const call = { session: { id: "s1" }, agent: AGENT.conductor };
    const paths = [join(repo.path, "a.ts")];
    const check = {
      ...call,
      id: "m2/c1",
      step: "m2",
      tool: "shell",
      kind: "shell",
      command,
      cwd: repo.path,
    } as const;

    await driver.emitUserPrompt(userPrompt("Fix the failing test"));
    await writeFile(join(repo.path, "a.ts"), "export const a = 1;\n");
    const edit = { ...call, id: "m1/c1", step: "m1", tool: "edit" };
    const edited = { exitCode: null, output: "", ms: null };
    await driver.emitToolAfter({ ...edit, kind: "edit", paths }, edited);
    await driver.emitToolBefore(check);
    await driver.emitToolAfter(check, { exitCode: 0, output: "120 pass\n", ms: 1_000 });
    const session = { id: "s1" };
    await driver.emitUsage({ session, input: 9_000, cacheRead: 5_000, output: 100, usd: 0.25 });
    await driver.emitIdle(conductorIdle());
    await driver.emitIdle(conductorIdle());

    expect(await omh.ctx.runner.read("s1")).toMatchObject({ node: "ready" });
    const rows = (await omh.rows()).map((row) =>
      row.kind === "transition" ? `${row.from} -${row.on}-> ${row.to}` : row.kind
    );
    expect(rows).toEqual([
      "start",
      "receipt",
      "request",
      "build -idle-> verify",
      "verify -joined-> ready",
    ]);
    expect((await omh.rows()).at(-1)).toMatchObject({ steps: 1, tokens: 9_100, usd: 0.25 });
    expect(driver.calls.map((made) => made.method)).not.toContain("exec");
    const notices = driver.calls.flatMap((made) =>
      made.method === "postNotice" ? [made.args[1]] : []
    );
    expect(notices).toMatchObject([
      { label: expect.stringMatching(/^OMH ✓ bun run check passed on /), quiet: true },
    ]);
  }
);

test("with no options, a quest whose fix rounds are spent asks the user, and writes no fault", async () => {
  let run = 0;
  const names = ["one", "two", "three", "four"];
  await using omh = await startOmh({
    script: {
      exec: () => ({ exitCode: 1, output: `fail: ${names[run++]}\n` }),
      ask: () => ({ kind: "dismissed" }),
    },
  });
  const { driver, repo } = omh;
  const agents = "# Project\n\n## Checks\n\n```sh\nbun run check\n```\n";
  await writeFile(join(repo.path, "AGENTS.md"), agents);

  await driver.emitUserPrompt(userPrompt("Fix the failing test"));
  for (const name of names) {
    await writeFile(join(repo.path, "a.ts"), `// ${name}\n`);
    await driver.emitIdle(conductorIdle());
  }

  expect(await omh.ctx.runner.read("s1")).toMatchObject({ node: "ask", question: "escalation" });
  const rows = await omh.rows();
  expect(rows.filter((row) => row.kind === "fault")).toEqual([]);
  expect(rows.at(-1)).toMatchObject({ from: "verify", on: "joined", to: "ask" });
  const said = driver.calls.flatMap((call) =>
    call.method === "postNotice" || call.method === "ask" ? [call.args[1]] : []
  );
  // `verifying` and `red` at each of three stops, then `verifying` and the question.
  expect(said).toHaveLength(8);
});

test("a push the user asks for at ready ships the quest that went green", async () => {
  await using omh = await startOmh({
    options: CHECK_ALONE,
  });
  const { driver, repo } = omh;
  const questNow = async () => {
    const state = await omh.ctx.runner.read("s1");
    return [state?.quest, state?.node, state?.outcome];
  };

  await driver.emitUserPrompt(userPrompt("Fix the failing test"));
  await writeFile(join(repo.path, "a.ts"), "export const a = 1;\n");
  await repo.git("switch", "-qc", "fix");
  await commitAll(omh);
  await ran(omh, shell(omh, "bun run check"));
  await driver.emitIdle(conductorIdle());
  await driver.emitIdle(conductorIdle());
  expect(await questNow()).toEqual([1, "ready", undefined]);
  await driver.emitUserPrompt(userPrompt("Push it"));
  await ran(omh, shell(omh, "git push -u origin fix"));

  expect(await questNow()).toEqual([1, "done", "shipped"]);
  const rows = (await omh.rows()).map((row) =>
    row.kind === "transition" ? `${row.from} -${row.on}-> ${row.to}` : row.kind
  );
  expect(rows).toEqual([
    "start",
    "receipt",
    "build -idle-> verify",
    "verify -joined-> ready",
    "prompt",
    "ship",
    "ready -shipped-> done",
    "done",
  ]);
});

test("after the user's no to a push whose check OMH ran, the stop ends the run and asks for no push", async () => {
  await using omh = await startOmh({
    options: CHECK_ALONE,
    script: { ask: () => ({ kind: "option", id: "cancel" }), exec: () => ({ exitCode: 0 }) },
  });
  const { driver, repo } = omh;
  await repo.git("commit", "--allow-empty", "-qm", "first");
  await writeFile(join(repo.path, "notes.md"), "mine\n");
  await driver.emitUserPrompt(userPrompt("Fix the test and push it"));
  await writeFile(join(repo.path, "a.ts"), "export const a = 1;\n");
  await repo.git("add", "a.ts");
  await repo.git("commit", "-qm", "fix");

  expect(await ran(omh, shell(omh, "git push"))).toMatchObject({ kind: "refused" });
  const before = driver.calls.length;
  await driver.emitIdle(conductorIdle());

  expect(driver.calls.slice(before)).toMatchObject([
    { method: "postNotice", args: [{ id: "s1" }, { quiet: true }] },
  ]);
  expect(await omh.ctx.runner.read("s1")).toMatchObject({ node: "ready" });
});

describe("a push beside the user's uncommitted notes, which they said yes to", () => {
  /** Edits, runs the check, commits the edit alone and pushes it, all before the first stop. */
  async function pushed(check: { exitCode: number; output: string }) {
    const omh = await startOmh({
      options: CHECK_ALONE,
      script: { ask: () => ({ kind: "option", id: "push" }) },
    });
    const write = (file: string) => writeFile(join(omh.repo.path, file), `${file}\n`);
    await omh.repo.git("commit", "--allow-empty", "-qm", "first");
    await write("notes.md");
    await omh.driver.emitUserPrompt(userPrompt("Fix the test and push it"));
    await write("a.ts");
    await ran(omh, shell(omh, "bun run check"), check);
    await omh.repo.git("add", "a.ts");
    await omh.repo.git("commit", "-qm", "fix");
    await ran(omh, shell(omh, "git push"));
    return { ...omh, write };
  }
  const methods = (omh: Started) => omh.driver.calls.map((call) => call.method);

  test.each([
    { exitCode: 0, output: "2 pass\n" },
    { exitCode: 1, output: "1 fail\n" },
  ])(
    "ends the quest as shipped at the next stop, with no notice: exit $exitCode",
    async (check) => {
      await using omh = await pushed(check);
      await omh.driver.emitIdle(conductorIdle());

      expect(await omh.ctx.runner.read("s1")).toMatchObject({ node: "done", outcome: "shipped" });
      expect(methods(omh)).toContain("ask");
      expect(methods(omh)).not.toContain("postNotice");
    }
  );

  test("leaves what the Conductor changes after it to be verified", async () => {
    await using omh = await pushed({ exitCode: 1, output: "1 fail\n" });
    await omh.write("b.ts");
    await omh.driver.emitIdle(conductorIdle());

    expect((await omh.ctx.runner.read("s1"))?.outcome).toBeUndefined();
    expect(methods(omh)).toContain("postNotice");
  });
});

describe("a check written with a pipe into tail (#110)", () => {
  const sources = ["the check option", "AGENTS.md"] as const;

  /** OMH with its own pieces, the user's no to any push, and `check` given by `source`. */
  async function questing(source: (typeof sources)[number], check: string): Promise<Started> {
    const omh = await startOmh({
      options: { ...CHECK_ALONE, check: source === "AGENTS.md" ? undefined : check },
      script: { exec: shExec, ask: () => ({ kind: "option", id: "cancel" }) },
    });
    const agents = `## Checks\n\n\`\`\`sh\n${check}\n\`\`\`\n`;
    if (source === "AGENTS.md") await writeFile(join(omh.repo.path, "AGENTS.md"), agents);
    await omh.driver.emitUserPrompt(userPrompt("Fix the test and push it"));
    await writeFile(join(omh.repo.path, "a.ts"), "export const a = 1;\n");
    return omh;
  }
  const node = async (omh: Started) => (await omh.ctx.runner.read("s1"))?.node;
  const execs = ({ driver }: Started) =>
    driver.calls.flatMap((call) => (call.method === "exec" ? [call.args[0]] : []));
  const shipped = async (omh: Started) =>
    (await omh.rows()).flatMap((row) => (row.kind === "ship" ? [[row.verdict, row.rule]] : []));

  test.each(sources)(
    "given by %s, failing in OMH's run, refuses the push and is red at the stop",
    async (source) => {
      await using omh = await questing(source, "false 2>&1 | tail -5");
      await commitAll(omh);

      expect(await ran(omh, shell(omh, "git push"))).toMatchObject({
        kind: "refused",
        reason: expect.stringMatching(/^OMH ran `false` on your working tree before the push/),
      });
      await omh.driver.emitIdle(conductorIdle());

      expect(execs(omh)).toEqual(["false"]);
      expect(await shipped(omh)).toEqual([["refused", "red"]]);
      expect(await node(omh)).toBe("build");
    }
  );

  test.each(sources)(
    "given by %s, failing in the Conductor's run of that line, is red at the stop, and the push is refused on the user's no",
    async (source) => {
      await using omh = await questing(source, "false 2>&1 | tail -5");

      const check = shell(omh, "false 2>&1 | tail -5");
      expect(await ran(omh, check, { exitCode: 1 })).toMatchObject({ pipefail: true });
      await omh.driver.emitIdle(conductorIdle());
      expect(await node(omh)).toBe("build");
      await commitAll(omh);

      expect(await ran(omh, shell(omh, "git push"))).toMatchObject({ kind: "refused" });
      expect(execs(omh)).toEqual([]);
      expect(await shipped(omh)).toEqual([["declined", "red"]]);
    }
  );

  test.each(sources)(
    "given by %s, passing in the Conductor's run of that line, counts, and OMH runs nothing",
    async (source) => {
      await using omh = await questing(source, "true 2>&1 | tail -5");

      await ran(omh, shell(omh, "true 2>&1 | tail -5"));
      await omh.driver.emitIdle(conductorIdle());
      await commitAll(omh);

      expect(await node(omh)).toBe("ready");
      expect(await ran(omh, shell(omh, "git push"))).toMatchObject({ kind: "allowed" });
      expect(execs(omh)).toEqual([]);
      expect(await shipped(omh)).toEqual([["ok", undefined]]);
    }
  );
});

test("a Checks block of several commands lets no push out on its first one, and has the user pick the check (#115, #127)", async () => {
  await using omh = await startOmh({
    options: { ...CHECK_ALONE, check: undefined },
    script: { exec: shExec, ask: () => ({ kind: "option", id: "cancel" }) },
  });
  const { repo, driver } = omh;
  await writeFile(join(repo.path, "AGENTS.md"), "## Checks\n\n```sh\ncd .\nfalse\n```\n");
  await driver.emitUserPrompt(userPrompt("Fix the test and push it"));
  await writeFile(join(repo.path, "a.ts"), "export const a = 1;\n");
  await driver.emitIdle(conductorIdle());
  await commitAll(omh);

  expect(await ran(omh, shell(omh, "git push"))).toMatchObject({ kind: "refused" });
  const labels = driver.calls.flatMap((call) =>
    call.method === "postNotice" ? [call.args[1].label.replace(/[0-9a-f]{7}/, "<tree>")] : []
  );
  expect(labels).toEqual(["OMH ▸ no check yet: OMH asks at the next push"]);
  const asked = driver.calls.flatMap((call) => (call.method === "ask" ? [call.args[1]] : []));
  expect(asked.map(({ options }) => options.map(({ id }) => id))).toEqual([
    ["push", "cd .", "false", "none", "cancel"],
  ]);
  expect(driver.calls.some((call) => call.method === "exec")).toBe(false);
  const rows = await omh.rows();
  expect(rows.filter((row) => row.kind === "receipt")).toEqual([]);
  expect(rows.filter((row) => row.kind === "ship")).toMatchObject([
    { verdict: "declined", rule: "no-check" },
  ]);
});

describe("a session that moves into another worktree of its repo (#128)", () => {
  /** As OpenCode does: each folder gets a plugin instance of its own, and the session is in one. */
  const startIn = (repo?: GitRepo): Promise<Started> =>
    startOmh({
      ...(repo && { repo }),
      options: { check: "bun run check" },
      script: {
        exec: () => ({ exitCode: 0 }),
        createHelper: () => ({ submits: [{ defects: [] }] }),
      },
    });
  const calls = ({ driver }: Started, method: string) =>
    driver.calls.filter((call) => call.method === method);
  const quest = ({ ctx }: Started) => ctx.runner.read("s1");

  test("goes on with its quest there: the stop, the Conductor's own check, the review and the push", async () => {
    await using root = await startIn();
    await published(root);
    await writeFile(join(root.repo.path, "notes.md"), "mine, and left behind\n");
    await root.driver.emitUserPrompt(userPrompt("Fix it in a new worktree, and push"));
    await using there = await startIn(await linkedWorktree(root.repo));

    await writeFile(join(there.repo.path, "a.ts"), "export const a = 1;\n");
    await there.driver.emitIdle(conductorIdle());
    const { path: cwd } = there.repo;
    expect(calls(there, "exec")).toMatchObject([{ args: ["bun run check", { cwd }] }]);
    expect(await quest(there)).toMatchObject({ quest: 1, node: "ready" });

    await commitWork(there);
    await ran(there, shell(there, "bun run check"));
    expect(await ran(there, shell(there, "git push"))).toEqual({ kind: "allowed" });
    await there.driver.emitIdle(conductorIdle());

    expect(calls(there, "exec")).toHaveLength(1);
    expect(calls(there, "createHelper")).toHaveLength(1);
    expect(await quest(there)).toMatchObject({ quest: 1, node: "done", outcome: "shipped" });
    const [ship, ...more] = (await there.rows()).filter((row) => row.kind === "ship");
    expect(ship).toMatchObject({ verdict: "ok" });
    expect(ship).not.toHaveProperty("rule");
    expect(more).toEqual([]);
    expect(root.driver.calls.filter(({ method }) => !/(Agent|Command)$/.test(method))).toEqual([]);
  });

  test("after a push refused from its first folder gets that commit its check and its review", async () => {
    await using root = await startIn();
    await published(root);
    await root.driver.emitUserPrompt(userPrompt("Fix it in a new worktree, and push"));
    await using there = await startIn(await linkedWorktree(root.repo));
    await commitWork(there);

    const line = `cd ${there.repo.path} && git push`;
    expect(await ran(root, shell(root, line))).toMatchObject({ kind: "refused" });
    expect(await ran(there, shell(there, "git push"))).toEqual({ kind: "allowed" });

    const rows = await there.rows();
    const ships = rows.filter((row) => row.kind === "ship");
    expect(ships).toMatchObject([{ verdict: "refused", rule: "elsewhere" }, { verdict: "ok" }]);
    const tree = ships.at(-1)?.tree;
    expect(rows.filter((row) => row.kind === "receipt")).toMatchObject([{ tree, exit: 0 }]);
    expect(rows.filter((row) => row.kind === "review")).toMatchObject([{ tree, verdict: "ship" }]);
    expect(calls(root, "ask")).toEqual([]);
  });

  test("and back is served by its first instance again, with what the quest has since", async () => {
    await using root = await startIn();
    await published(root);
    await root.driver.emitUserPrompt(userPrompt("Fix it"));
    await using there = await startIn(await linkedWorktree(root.repo));
    await writeFile(join(there.repo.path, "a.ts"), "export const a = 1;\n");
    await ran(there, shell(there, "bun run check"));

    await writeFile(join(root.repo.path, "a.ts"), "export const a = 1;\n");
    await root.driver.emitIdle(conductorIdle());

    // The same files, so the run in the worktree speaks for them here too.
    expect(await quest(root)).toMatchObject({ quest: 1, node: "ready" });
    expect(calls(root, "exec")).toEqual([]);
  });

  test("and back after the quest's end leaves the user's own work there alone, at a stop and at their prompt", async () => {
    await using root = await startIn();
    await published(root);
    await root.driver.emitUserPrompt(userPrompt("Fix it in a new worktree, push, and come back"));
    await using there = await startIn(await linkedWorktree(root.repo));
    await commitWork(there);
    await there.driver.emitIdle(conductorIdle());
    expect(await ran(there, shell(there, "git push"))).toEqual({ kind: "allowed" });
    await writeFile(join(root.repo.path, "notes.md"), "mine, and unfinished\n");

    await root.driver.emitIdle(conductorIdle());
    expect(await quest(root)).toMatchObject({ quest: 1, node: "done", outcome: "shipped" });
    expect(calls(root, "exec")).toEqual([]);

    await root.driver.emitUserPrompt(userPrompt("What did you change?"));
    const startTree = await treeOf(root.repo.path);
    expect(await quest(root)).toMatchObject({ quest: 2, startTree });
  });
});
