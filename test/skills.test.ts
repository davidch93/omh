// The scripts of `.agents/skills/` run on today's core. They use its testing helpers and the trace's
// rows, so a change there breaks them, and nobody would see it before the next agent that needs one.
import { expect, test } from "bun:test";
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
