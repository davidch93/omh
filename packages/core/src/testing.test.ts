import { expect, test } from "bun:test";
import { nameOf } from "@omh/assets";
import type { Notice } from "./host/types";
import { startOnFake } from "./testing";

const model = nameOf("critic", "model");
const user = nameOf("critic", "user");

/** Runs a session in which OMH posts `notice`, to its end. */
async function posting(notice: Notice): Promise<void> {
  await using omh = await startOnFake();
  await omh.ctx.host.postNotice({ id: "s1" }, notice);
}

test("a session on the fake host ends well only if each reader has an agent's name in their form", async () => {
  await posting({ label: `OMH ▸ ${user} reads it`, text: `OMH: ${model} reads it.` });

  await expect(posting({ label: "OMH ▸ reading", text: `OMH: ${user} reads it.` })).rejects.toThrow(
    `AGENTS.md):\nOMH: ${user} reads it.`
  );
  await expect(posting({ label: `OMH ▸ ${model} reads it`, text: "OMH" })).rejects.toThrow(
    `AGENTS.md):\nOMH ▸ ${model} reads it`
  );
});
