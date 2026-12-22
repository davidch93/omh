import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { z } from "zod";
import { type Config, ConfigSchema, MAX_TIMEOUT_MS, parseConfig } from "./config";
import { configOf } from "./testing";

const DEFAULTS: Config = {
  checkTimeoutMs: 600_000,
  fix: { maxRounds: 3 },
  review: { maxPerQuest: 2 },
  plan: { maxStopsPerStep: 3 },
  critic: { timeoutMs: 360_000 },
  scout: {},
  ship: { patterns: [] },
  flags: { escalate: false, critic: true, budget: true },
};

function errorOf(options: unknown): string {
  const result = parseConfig(options);
  if (result.kind !== "invalid") throw new Error("the options parsed");
  return result.error;
}

describe("parseConfig", () => {
  test.each([{}, undefined, null])("returns the defaults for %p", (options) => {
    expect(configOf(options)).toEqual(DEFAULTS);
  });

  test("keeps the defaults a nested object leaves out", () => {
    const critic = { model: "provider/strong" };
    const config = configOf({ critic, flags: { critic: false }, check: "make test" });

    expect(config).toEqual({
      ...DEFAULTS,
      check: "make test",
      critic: { ...critic, timeoutMs: 360_000 },
      flags: { ...DEFAULTS.flags, critic: false },
    });
  });

  test("an invalid option gives one error that names the key", () => {
    expect(errorOf({ fix: { maxRounds: -1 } })).toMatchInlineSnapshot(
      `"OMH options are invalid: fix.maxRounds: Too small: expected number to be >=0"`
    );
  });

  test("an unknown key is refused by name, so a typo never passes for a default", () => {
    expect(errorOf({ checkTimeout: 5_000, fix: { rounds: 2 } })).toMatchInlineSnapshot(
      `"OMH options are invalid: fix.rounds: not an OMH option; checkTimeout: not an OMH option"`
    );
  });

  test.each([
    ["small", { small: { files: 0, lines: 0 } }],
    ["riskPaths", { riskPaths: ["**/auth/**"] }],
    ["nudge", { nudge: { files: 8, dirs: 2 } }],
    ["guards", { guards: { testGlobs: [], gateFiles: [] } }],
    ["mask", { mask: { minChars: 2_000, minAgeTurns: 10, batchTurns: 20 } }],
    ["budget", { budget: { tokens: 2_000_000, usd: 20, minutes: 120 } }],
    ["flags.mask", { flags: { mask: true } }],
    ["flags.card", { flags: { card: true } }],
  ])("%s, an option until v0.2.0, is refused by name, so nobody counts on it", (key, options) => {
    expect(errorOf(options)).toBe(`OMH options are invalid: ${key}: not an OMH option`);
  });

  test("every wrong key is in the one error", () => {
    expect(
      errorOf({ check: "", ship: { patterns: "npm publish" }, flags: { critic: "no" } })
    ).toMatchInlineSnapshot(
      `"OMH options are invalid: check: Too small: expected string to have >=1 characters; ship.patterns: Invalid input: expected array, received string; flags.critic: Invalid input: expected boolean, received string"`
    );
  });

  test("options that are no object are refused whole", () => {
    expect(errorOf("strict")).toMatchInlineSnapshot(
      `"OMH options are invalid: options: Invalid input: expected object, received string"`
    );
  });

  test("checkMatch must compile", () => {
    expect(configOf({ checkMatch: "^bun run (check|test)$" }).checkMatch).toBe(
      "^bun run (check|test)$"
    );
    expect(errorOf({ checkMatch: "bun run (check" })).toMatchInlineSnapshot(
      `"OMH options are invalid: checkMatch: expected a valid regular expression"`
    );
  });
});

describe("timeout options", () => {
  const TIMEOUTS = [
    ["checkTimeoutMs", (value: unknown) => ({ checkTimeoutMs: value })],
    ["critic.timeoutMs", (value: unknown) => ({ critic: { timeoutMs: value } })],
  ] as const;

  test.each(TIMEOUTS)("%s takes 1 ms up to 2³¹ − 1 ms", (_, options) => {
    expect(() => configOf(options(1))).not.toThrow();
    expect(() => configOf(options(MAX_TIMEOUT_MS))).not.toThrow();
  });

  test.each(
    TIMEOUTS.flatMap(([key, options]) =>
      [MAX_TIMEOUT_MS + 1, 0, -5, 1.5, Number.NaN, "600000"].map(
        (value) => [key, value, options(value)] as const
      )
    )
  )("%s refuses %p, naming the key", (key, _, options) => {
    expect(errorOf(options)).toBe(
      `OMH options are invalid: ${key}: expected a whole number of milliseconds from 1 to 2147483647`
    );
  });
});

describe("docs/reference/configuration.md", () => {
  const PAGE = join(import.meta.dir, "../../../docs/reference/configuration.md");

  test("lists every option once, with its default", async () => {
    const page = await Bun.file(PAGE).text();
    const rows = [...page.matchAll(/^\| `([\w.]+)` +\| `?(.+?)`? +\|/gm)];
    const documented = rows.map(([, key = "", fallback = ""]) => [key, fallback]);

    expect(documented.toSorted()).toEqual(optionsOf(z.toJSONSchema(ConfigSchema, { io: "input" })));
  });

  /** Each option's dotted key with its default as JSON, or `none`, sorted by key. */
  function optionsOf(schema: z.core.JSONSchema.BaseSchema, prefix = ""): string[][] {
    return Object.entries(schema.properties ?? {})
      .flatMap(([name, option]) => {
        if (typeof option === "boolean") throw new Error(`${prefix}${name} has no schema`);
        if (option.properties) return optionsOf(option, `${prefix}${name}.`);
        const fallback = "default" in option ? JSON.stringify(option.default) : "none";
        return [[`${prefix}${name}`, fallback]];
      })
      .toSorted();
  }
});
