import { expect, test } from "bun:test";
import plugin from "./index";

test("setup returns a cleanup that is safe to call twice", async () => {
  const cleanup = await plugin.setup();

  await cleanup();
  await expect(cleanup()).resolves.toBeUndefined();
});
