import { expect, test } from "bun:test";
import manifest from "../package.json";
import { atLeast, hostRefusal, SUPPORTED_HOSTS } from "./version";

test.each([
  ["2.5.1", true],
  ["v2.5.1", true],
  ["2.5.12", true],
  ["2.5.1-beta.1", false],
  ["2.5.0", false],
  ["2.6.0-beta.1", true],
  ["2.6.0", true],
  ["2.6.3", true],
  ["2.7.0", true],
  ["2.8.0-beta.1", false],
  ["2.8.0", false],
  ["3.0.0", false],
  ["0.0.0-dev", false],
  ["dev", false],
  ["", false],
])("OpenCode %j loads OMH: %p", (version, loads) => {
  expect(hostRefusal(version) === undefined).toBe(loads);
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

test("the package states the range the adapter enforces", () => {
  expect(manifest.engines.opencode).toBe(SUPPORTED_HOSTS);
});

test("the refusal's wording", () => {
  expect(hostRefusal("2.8.0")).toMatchInlineSnapshot(
    `"OMH did not load: it supports OpenCode >=2.5.1 <2.8.0, and this is OpenCode 2.8.0. Sessions run without OMH."`
  );
});
