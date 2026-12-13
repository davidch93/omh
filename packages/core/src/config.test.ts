import { describe, expect, test } from "bun:test";
import { type Config, MAX_TIMEOUT_MS, parseConfig } from "./config";

const DEFAULTS: Config = {
  checkTimeoutMs: 600_000,
  small: { files: 3, lines: 100 },
  riskPaths: ["**/auth/**", "**/migrations/**", "**/infra/**", "**/payments/**"],
  fix: { maxRounds: 3 },
  review: { maxPerQuest: 2 },
  nudge: { files: 8, dirs: 2 },
  plan: { maxStopsPerStep: 3 },
  critic: { timeoutMs: 360_000 },
  scout: {},
  budget: { tokens: 2_000_000, usd: 20, minutes: 120 },
  mask: { minChars: 2_000, minAgeTurns: 10, batchTurns: 20 },
  ship: { patterns: [] },
  guards: { testGlobs: [], gateFiles: [] },
  flags: { escalate: true, critic: true, mask: true, card: true, budget: true },
};

function configOf(options: unknown): Config {
  const result = parseConfig(options);
  if (result.kind !== "ok") throw new Error(result.error);
  return result.config;
}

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
    const config = configOf({ small: { files: 5 }, flags: { critic: false }, check: "make test" });

    expect(config).toEqual({
      ...DEFAULTS,
      check: "make test",
      small: { files: 5, lines: 100 },
      flags: { ...DEFAULTS.flags, critic: false },
    });
  });

  test("a list replaces its default", () => {
    expect(configOf({ riskPaths: ["**/billing/**"] }).riskPaths).toEqual(["**/billing/**"]);
  });

  test("an invalid option gives one error that names the key", () => {
    expect(errorOf({ small: { files: -1 } })).toMatchInlineSnapshot(
      `"OMH options are invalid: small.files: Too small: expected number to be >=0"`
    );
  });

  test("an unknown key is refused by name, so a typo never passes for a default", () => {
    expect(errorOf({ checkTimeout: 5_000, fix: { rounds: 2 } })).toMatchInlineSnapshot(
      `"OMH options are invalid: fix.rounds: not an OMH option; checkTimeout: not an OMH option"`
    );
  });

  test("every wrong key is in the one error", () => {
    expect(
      errorOf({ check: "", riskPaths: "**/auth/**", flags: { mask: "no" } })
    ).toMatchInlineSnapshot(
      `"OMH options are invalid: check: Too small: expected string to have >=1 characters; riskPaths: Invalid input: expected array, received string; flags.mask: Invalid input: expected boolean, received string"`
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
