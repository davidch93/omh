// The scripts of `.agents/skills/` run on today's core. They use its testing helpers and the trace's
// rows, so a change there breaks them, and nobody would see it before the next agent that needs one.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SKILLS = join(import.meta.dir, "../.agents/skills");

async function script(path: string, ...args: string[]) {
  const run = Bun.spawn(["bun", join(SKILLS, path), ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ]);
  return { exit: await run.exited, out, err };
}

test("probe-quest plays each order through the check, the Critic and the user's answer", async () => {
  const quest = ["critic=block", "prompt", "edit", "commit", "push", "any:push,stop", "stop"];
  const { out, err } = await script("probe-quest/scripts/probe.ts", ...quest);
  expect(err).toBe("");
  expect(out).toMatchInlineSnapshot(`
    "2 orders, 2 outcomes (pushes in order, then the end):
        1  refused/review, confirmed/review, end done/shipped
             critic=block prompt edit commit push push stop
        1  refused/review, end ready
             critic=block prompt edit commit push stop stop
    "
  `);
});

test("probe-quest refuses an event that it doesn't know", async () => {
  const { exit, err } = await script("probe-quest/scripts/probe.ts", "prompt", "psuh");
  expect(exit).toBe(1);
  expect(err).toContain('"psuh" is no event');
});

test("plant-breaks tells a break that a test catches from one that none does, and from one that proves nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omh-skills-"));
  const file = "packages/core/src/graph/guards.ts";
  const each = [
    ["a red counts as green", 'join.check !== "fail"', "true"],
    ["nothing changes", 'join.check !== "fail"', '!(join.check === "fail")'],
    ["the code doesn't load", 'join.check !== "fail"', "= ="],
    ["the types don't fit", 'join.check !== "fail"', 'join.check !== ("fail" as number)'],
    ["the text isn't there", "no such text", "x"],
  ];
  const breaks = each.map(
    ([name, from, to]) => `### ${file}: ${name}\n<<<<\n${from}\n====\n${to}\n>>>>\n`
  );
  try {
    await Bun.write(join(dir, "breaks"), breaks.join(""));
    const tests = "packages/core/src/graph/guards.test.ts";
    const { out, err } = await script("plant-breaks/scripts/plant.ts", join(dir, "breaks"), tests);
    expect(err).toBe("");
    expect(out).toMatchInlineSnapshot(`
      "caught    a red counts as green
                  by green > check fail: false
      SURVIVED  nothing changes
                  packages/core/src/graph/guards.ts
      void      the code doesn't load
                  the code doesn't load: error: Unexpected =
      void      the types don't fit
                  tsc refuses it
      void      the text isn't there
                  the old text is there 0 times, not once
      5 breaks: 1 caught, 1 survived, 3 void.
      "
    `);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
