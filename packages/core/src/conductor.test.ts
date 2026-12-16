import { expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CAST, PROMPTS } from "@omh/assets";
import { conductor } from "./conductor";
import { AGENT, type AgentDef, type ToolCall } from "./host/types";
import { start } from "./plugin";
import { createFakeHost, gitRepo, startOnFake, stubParts } from "./testing";

const call = (kind: "schedule" | "shell", agent: string): ToolCall =>
  kind === "shell"
    ? { id: "m/c1", session: { id: "s1" }, tool: "shell", agent, kind, command: "ls", cwd: "/r" }
    : { id: "m/c2", session: { id: "s1" }, tool: "automation_create", agent, kind };

test("the Conductor is a primary agent in the cast's name and colour, on the host's model, tools and rules, which may start only Scouts", async () => {
  await using started = await startOnFake({ modules: [conductor] });

  const registered = started.driver.calls.flatMap((c) =>
    c.method === "registerAgent" ? [c.args[0]] : []
  );

  expect(registered).toEqual([
    {
      id: AGENT.conductor,
      mode: "primary",
      prompt: expect.any(String),
      name: CAST.conductor.name,
      color: CAST.conductor.color,
      permissions: { subagents: [AGENT.explore] },
    } satisfies AgentDef,
  ]);
});

test("its prompt names the Scouts' agent, which code fills in from AGENT, so conductor.md spells no host id", async () => {
  await using started = await startOnFake({ modules: [conductor] });

  const prompt = started.driver.agent(AGENT.conductor)?.prompt;

  expect(PROMPTS.conductor).toContain("(subagent: {{scout}})");
  expect(PROMPTS.conductor).not.toMatch(new RegExp(`\\b${AGENT.explore}\\b`));
  expect(prompt).toContain(`(subagent: ${AGENT.explore})`);
  expect(prompt).not.toContain("{{");
});

/** The line of the prompt that names OMH's check, in a project with this `AGENTS.md`. */
async function checkLine(agents: string, options = {}): Promise<string | undefined> {
  await using repo = await gitRepo();
  await writeFile(join(repo.path, "AGENTS.md"), agents);
  const { host, driver } = createFakeHost();
  const stop = await start(host, { directory: repo.path, options }, [conductor], stubParts);
  const prompt = driver.agent(AGENT.conductor)?.prompt;
  await stop();
  return prompt?.split("\n").find((line) => line.startsWith("OMH's check"));
}

const SEVERAL = "## Checks\n\n```sh\nuv run pytest\nuv run ruff check\n```\n";

test.each([
  ["the first command of several, the only one OMH runs", SEVERAL, {}, "`uv run pytest`"],
  [
    "the check option, as the user wrote it",
    SEVERAL,
    { check: "PROJECT=ci$$ make check" },
    "`PROJECT=ci$$ make check`",
  ],
  ["none, in a project whose check OMH cannot find", "Run `make` first.\n", {}, "none found"],
])(
  "its prompt names the check OMH runs, so the Conductor knows what is left to it: %s",
  async (_, agents, options, check) => {
    expect(await checkLine(agents, options)).toBe(`OMH's check for this project: ${check}.`);
  }
);

test("an automation call by the Conductor is refused, with a reason it can act on", async () => {
  await using started = await startOnFake({ modules: [conductor] });

  const outcome = await started.driver.emitToolBefore(call("schedule", AGENT.conductor));

  expect(outcome).toMatchInlineSnapshot(`
    {
      "kind": "refused",
      "reason": "OMH: the Conductor may not use automations, because an automation runs its command later, where OMH cannot check it. Run the command now, or tell the user what to schedule.",
    }
  `);
});

test("another agent's automation call, and the Conductor's other calls, run", async () => {
  await using started = await startOnFake({ modules: [conductor] });
  const { driver } = started;

  expect(await driver.emitToolBefore(call("schedule", "build"))).toEqual({ kind: "allowed" });
  expect(await driver.emitToolBefore(call("shell", AGENT.conductor))).toEqual({ kind: "allowed" });
});
