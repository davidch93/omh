import { expect, test } from "bun:test";
import { BACKGROUND_REFUSAL, toolRefusal } from "./unseen";

test("the background refusal's wording", () => {
  expect(BACKGROUND_REFUSAL).toMatchInlineSnapshot(
    `"OMH: this agent may not leave a shell running in the background. Run it in the foreground."`
  );
});

test("the wording when an agent's rules close a tool", () => {
  expect(toolRefusal("explore", "docs_lookup")).toMatchInlineSnapshot(
    `"OMH: the explore agent may not use docs_lookup."`
  );
  expect(toolRefusal("explore", "Read", false)).toMatchInlineSnapshot(
    `"OMH: the explore agent has no tool named Read. Use one from its tool list."`
  );
});
