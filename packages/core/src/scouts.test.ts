import { expect, test } from "bun:test";
import { CAST, PROMPTS } from "@omh/assets";
import { AGENT, type AgentDef } from "./host/types";
import { READ_ONLY } from "./readonly";
import { scouts } from "./scouts";
import { startOnFake } from "./testing";

/** `explore` as the host hands it to a transform: no prompt and no rules (#9). */
const explore: AgentDef = {
  id: AGENT.explore,
  mode: "subagent",
  name: "explore",
  model: "anthropic/claude-sonnet-5-5",
};

test("explore becomes the Scout: its report format, name, colour and read-only rules, on the host's model", async () => {
  await using started = await startOnFake({ modules: [scouts] });

  expect(started.driver.agent(AGENT.explore, explore)).toEqual({
    id: AGENT.explore,
    mode: "subagent",
    model: "anthropic/claude-sonnet-5-5",
    name: CAST.scout.name,
    color: CAST.scout.color,
    prompt: PROMPTS.scout,
    permissions: READ_ONLY,
  });
});

test("scout.model, when set, replaces the host's model", async () => {
  const model = "anthropic/claude-haiku-5-5";
  await using started = await startOnFake({ modules: [scouts], options: { scout: { model } } });

  expect(started.driver.agent(AGENT.explore, explore)?.model).toBe(model);
});

test("Scouts add no onToolBefore handler: the adapter keeps their rules, background runs included", async () => {
  await using started = await startOnFake({ modules: [scouts] });

  expect(started.driver.live().onToolBefore).toBe(0);
  expect(started.driver.calls.map((c) => c.method)).toEqual(["transformAgent"]);
});
