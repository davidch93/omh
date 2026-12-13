import { expect, test } from "bun:test";
import { PROMPTS } from "@omh/assets";

test("core reads the Critic's prompt through @omh/assets", async () => {
  const file = Bun.file(new URL("../prompts/critic.md", import.meta.resolve("@omh/assets")));

  expect(PROMPTS.critic).toBe(await file.text());
});
