// The plugin options and their defaults. Every key may be left out, and a nested object given in
// part keeps the defaults of the keys it leaves out.
import { z } from "zod";

/**
 * 2³¹ − 1. A JS timer given a longer delay fires after 1 ms, and a timeout option reaches timers raw:
 * the host times the Conductor's check with `checkTimeoutMs`, and the adapter the Critic with
 * `critic.timeoutMs`.
 */
export const MAX_TIMEOUT_MS = 2 ** 31 - 1;

const timeoutMs = (fallback: number) => {
  const error = `expected a whole number of milliseconds from 1 to ${MAX_TIMEOUT_MS}`;
  return z
    .number({ error })
    .int({ error })
    .min(1, { error })
    .max(MAX_TIMEOUT_MS, { error })
    .default(fallback);
};
const count = (fallback: number) => z.number().int().nonnegative().default(fallback);
const wholePositive = (fallback: number) => z.number().int().positive().default(fallback);
const positive = (fallback: number) => z.number().positive().default(fallback);
const flag = z.boolean().default(true);
const model = z.string().min(1).optional();
const patterns = (fallback: readonly string[] = []) =>
  z.array(z.string().min(1)).default(() => [...fallback]);
const section = <Shape extends z.ZodRawShape>(shape: Shape) => {
  const schema = z.strictObject(shape);
  // Each key of a section has a default or may be left out, so `{}` parses to the defaults.
  return schema.prefault({} as z.input<typeof schema>);
};

const RISK_PATHS = ["**/auth/**", "**/migrations/**", "**/infra/**", "**/payments/**"];

const ConfigSchema = z.strictObject({
  /** The project's check command. Left out, OMH looks for it in the project's `AGENTS.md`. */
  check: z.string().min(1).optional(),
  /** A regular expression that also counts a command as the check, such as a wrapper script. */
  checkMatch: z
    .string()
    .min(1)
    .refine(isRegExp, { error: "expected a valid regular expression" })
    .optional(),
  checkTimeoutMs: timeoutMs(600_000),
  /** The ref diffs are measured against. Left out, the merge-base with the default branch. */
  base: z.string().min(1).optional(),
  small: section({ files: count(3), lines: count(100) }),
  riskPaths: patterns(RISK_PATHS),
  fix: section({ maxRounds: count(3) }),
  review: section({ maxPerQuest: count(2) }),
  /** With no plan, a diff over `files` files across at least `dirs` top-level directories. */
  nudge: section({ files: count(8), dirs: count(2) }),
  plan: section({ maxStopsPerStep: wholePositive(3) }),
  critic: section({ model, timeoutMs: timeoutMs(360_000) }),
  scout: section({ model }),
  budget: section({ tokens: wholePositive(2_000_000), usd: positive(20), minutes: positive(120) }),
  mask: section({ minChars: count(2_000), minAgeTurns: count(10), batchTurns: wholePositive(20) }),
  /** Each added to the built-in ship commands. */
  ship: section({ patterns: patterns() }),
  /** Each added to the built-in globs. */
  guards: section({ testGlobs: patterns(), gateFiles: patterns() }),
  flags: section({ escalate: flag, critic: flag, mask: flag, card: flag, budget: flag }),
});
export type Config = z.infer<typeof ConfigSchema>;

export type ConfigResult = { kind: "ok"; config: Config } | { kind: "invalid"; error: string };

/** `error` is one line for the user, naming each key that is wrong. */
export function parseConfig(options: unknown): ConfigResult {
  const parsed = ConfigSchema.safeParse(options ?? {});
  if (parsed.success) return { kind: "ok", config: parsed.data };
  const issues = parsed.error.issues.flatMap(describe);
  return { kind: "invalid", error: `OMH options are invalid: ${issues.join("; ")}` };
}

function describe(issue: z.core.$ZodIssue): string[] {
  if (issue.code === "unrecognized_keys") {
    return issue.keys.map((key) => `${keyOf([...issue.path, key])}: not an OMH option`);
  }
  return [`${keyOf(issue.path) || "options"}: ${issue.message}`];
}

const keyOf = (path: readonly PropertyKey[]) => path.map(String).join(".");

function isRegExp(source: string): boolean {
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
}
