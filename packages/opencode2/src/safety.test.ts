import { expect, test } from "bun:test";
import { ToolRefusal } from "@omh/core";
import { z } from "zod";
import { createValidator, withHostSafety, withRefusals } from "./safety";
import { recorder } from "./testing";

test("a throw is logged, and gives nothing", async () => {
  const { lines, log } = recorder();
  const result = await withHostSafety(log, "idle", () => {
    throw new Error("boom");
  });
  expect(result).toBeUndefined();
  expect(lines).toHaveLength(1);
  expect(lines[0]?.event).toBe("error");
  expect(lines[0]?.fields?.hook).toBe("idle");
  expect(String(lines[0]?.fields?.error)).toContain("boom");
});

test("execute.before passes a ToolRefusal on, and only that", async () => {
  const { lines, log } = recorder();
  const refusal = new ToolRefusal("no");
  await expect(
    withRefusals(log, "tool.before", async () => {
      throw refusal;
    })
  ).rejects.toBe(refusal);
  const result = await withRefusals(log, "tool.before", async () => {
    throw new Error("bug");
  });
  expect(result).toBeUndefined();
  expect(lines.map((line) => line.event)).toEqual(["error"]);
});

test("a payload that fails its schema is dropped, and logged once for its type", () => {
  const { lines, log } = recorder();
  const validate = createValidator(log);
  const schema = z.object({ n: z.number() });
  expect(validate("usage", schema, { n: 1 })).toEqual({ n: 1 });
  expect(validate("usage", schema, { n: "1" })).toBeUndefined();
  expect(validate("usage", schema, {})).toBeUndefined();
  expect(validate("idle", schema, {})).toBeUndefined();
  expect(lines.map((line) => [line.event, line.fields?.type])).toEqual([
    ["invalid", "usage"],
    ["invalid", "idle"],
  ]);
});
