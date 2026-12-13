import { expect, test } from "bun:test";
import { CAST, PROMPTS } from "@omh/assets";
import { AGENT, AgentDefSchema } from "./host/types";

test("core reads the Critic's prompt through @omh/assets", async () => {
  const file = Bun.file(new URL("../prompts/critic.md", import.meta.resolve("@omh/assets")));

  expect(PROMPTS.critic).toBe(await file.text());
});

test("every persona in the cast fits an agent's display name and colour", () => {
  for (const persona of Object.values(CAST)) {
    const agent = { id: AGENT.conductor, mode: "primary", ...persona };

    expect(AgentDefSchema.safeParse(agent).success).toBe(true);
  }
});
