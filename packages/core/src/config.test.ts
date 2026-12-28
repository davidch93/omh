import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { z } from "zod";
import { type Config, ConfigSchema, MAX_TIMEOUT_MS, parseConfig } from "./config";
import { configOf } from "./testing";

const DEFAULTS: Config = {
  checkTimeoutMs: 600_000,
  fix: { maxRounds: 3 },
  review: { maxPerQuest: 2 },
  critic: { timeoutMs: 900_000, minors: "report" },
  scout: {},
  ship: { patterns: [] },
  flags: { critic: true },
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
      critic: { ...DEFAULTS.critic, ...critic },
      flags: { ...DEFAULTS.flags, critic: false },
    });
  });

  test("an invalid option gives one error that names the key", () => {
    expect(errorOf({ fix: { maxRounds: -1 } })).toMatchInlineSnapshot(
      `"OMH options are invalid: fix.maxRounds: Too small: expected number to be >=0"`
    );
  });

  test("`critic.minors` takes its two words alone", () => {
    expect(configOf({ critic: { minors: "fix" } }).critic.minors).toBe("fix");
    expect(errorOf({ critic: { minors: true } })).toMatchInlineSnapshot(
      `"OMH options are invalid: critic.minors: Invalid option: expected one of "report"|"fix""`
    );
  });

  test("an unknown key is refused by name, so a typo never passes for a default", () => {
    expect(errorOf({ checkTimeout: 5_000, fix: { rounds: 2 } })).toMatchInlineSnapshot(
      `"OMH options are invalid: fix.rounds: not an OMH option; checkTimeout: not an OMH option"`
    );
  });

  test("an option that a release took out is ignored, and one beside it holds", () => {
    const flags = { mask: false, card: false, escalate: true, budget: false };
    const removed = {
      small: { files: 5, lines: 200 },
      riskPaths: ["migrations/**"],
      nudge: { files: 4, dirs: 1 },
      guards: { testGlobs: ["test/**"], gateFiles: ["check.sh"] },
      mask: { minChars: 500, minAgeTurns: 5, batchTurns: 10 },
      budget: { tokens: 1_000, usd: 1, minutes: 10 },
      plan: { maxStopsPerStep: 1 },
    };

    expect(configOf({ ...removed, flags })).toEqual(DEFAULTS);
    expect(configOf({ ...removed, flags: { ...flags, critic: false } })).toEqual({
      ...DEFAULTS,
      flags: { critic: false },
    });
  });

  test("beside an ignored option, one that OMH never had is still refused by name", () => {
    const options = { small: {}, critc: { model: "provider/strong" }, scout: { budget: 1 } };

    expect(errorOf(options)).toMatchInlineSnapshot(
      `"OMH options are invalid: scout.budget: not an OMH option; critc: not an OMH option"`
    );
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
