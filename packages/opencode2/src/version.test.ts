import { expect, test } from "bun:test";
import manifest from "../package.json";
import { atLeast, SUPPORTED_HOSTS, supportOf } from "./version";

test.each([
  ["2.5.1", "tested"],
  ["v2.5.1", "tested"],
  ["2.5.12", "tested"],
  ["2.6.0-beta.1", "tested"],
  ["2.6.0", "tested"],
  ["2.6.3", "tested"],
  ["2.7.0", "tested"],
  ["2.7.99", "tested"],
  ["2.8.0-beta.1", "untested"],
  ["2.8.0", "untested"],
  ["v2.8.0", "untested"],
  ["2.10.3", "untested"],
  ["2.5.1-beta.1", "refused"],
  ["2.5.0", "refused"],
  ["1.99.0", "refused"],
  ["3.0.0-beta.1", "refused"],
  ["3.0.0", "refused"],
  ["3.8.0", "refused"],
  ["0.0.0-dev", "refused"],
  ["0.0.0-dev-1631", "refused"],
  ["dev", "refused"],
  ["2.8", "refused"],
  ["", "refused"],
])("OpenCode %j is %s", (version, kind) => {
  expect(supportOf(version).kind as string).toBe(kind);
});

test.each([
  ["2.6.4", true],
  ["v2.6.4", true],
  ["2.6.10", true],
  ["2.7.0-beta.1", true],
  ["2.6.4-beta.1", false],
  ["2.6.3", false],
  ["dev", false],
])("OpenCode %j is 2.6.4 or later: %p", (version, later) => {
  expect(atLeast(version, [2, 6, 4])).toBe(later);
});

test("the package states the range that OMH is tested on", () => {
  expect(manifest.engines.opencode).toBe(SUPPORTED_HOSTS);
});

test("the refusal's wording", () => {
  expect(supportOf("3.0.0")).toMatchInlineSnapshot(`
    {
      "kind": "refused",
      "reason": "OMH did not load: it supports OpenCode >=2.5.1 <2.8.0, and this is OpenCode 3.0.0. Sessions run without OMH.",
    }
  `);
});
