import { expect, test } from "bun:test";
import manifest from "../package.json";
import { hostRefusal, SUPPORTED_HOSTS } from "./version";

test.each([
  ["2.5.1", true],
  ["v2.5.1", true],
  ["2.5.12", true],
  ["2.5.1-beta.1", false],
  ["2.5.0", false],
  ["2.6.0-beta.1", true],
  ["2.6.0", true],
  ["2.6.3", true],
  ["2.7.0-beta.1", false],
  ["2.7.0", false],
  ["3.0.0", false],
  ["0.0.0-dev", false],
  ["dev", false],
  ["", false],
])("OpenCode %j loads OMH: %p", (version, loads) => {
  expect(hostRefusal(version) === undefined).toBe(loads);
});

test("the package states the range the adapter enforces", () => {
  expect(manifest.engines.opencode).toBe(SUPPORTED_HOSTS);
});

test("the refusal's wording", () => {
  expect(hostRefusal("2.7.0")).toMatchInlineSnapshot(
    `"OMH did not load: it supports OpenCode >=2.5.1 <2.7.0, and this is OpenCode 2.7.0. Sessions run without OMH."`
  );
});
