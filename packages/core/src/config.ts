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
const flag = (fallback: boolean) => z.boolean().default(fallback);
const model = z.string().min(1).optional();
const section = <Shape extends z.ZodRawShape>(shape: Shape) => {
  const schema = z.strictObject(shape);
  // Each key of a section has a default or may be left out, so `{}` parses to the defaults.
  return schema.prefault({} as z.input<typeof schema>);
};

export const ConfigSchema = z.strictObject({
  /**
   * The project's check command. Left out, OMH looks for it in the project's `AGENTS.md`, then its
   * `CLAUDE.md`, and else goes by the user's answer (#127).
   */
  check: z.string().min(1).optional(),
  /**
   * A regular expression that also counts a command as the check, such as a wrapper script. It
   * must match the whole command, and a command that chains another never counts.
   */
  checkMatch: z
    .string()
    .min(1)
    .refine(isRegExp, { error: "expected a valid regular expression" })
    .optional(),
  checkTimeoutMs: timeoutMs(600_000),
  fix: section({ maxRounds: count(3) }),
  /** The first review, then one for each commit that follows a refusal (#17). */
  review: section({ maxPerQuest: count(2) }),
  critic: section({
    model,
    timeoutMs: timeoutMs(900_000),
    /** With `fix`, those of a prompt's first review are fixed before the push goes out (#201). */
    minors: z.enum(["report", "fix"]).default("report"),
  }),
  scout: section({ model }),
  /**
   * Each names a command that ships by its first words, such as `npm publish`. They are added to the
   * built-in ones, so the user's list never drops one.
   */
  ship: section({ patterns: z.array(z.string().min(1)).default(() => []) }),
  flags: section({
    // The reviews before a push (#20, #17).
    critic: flag(true),
  }),
});
export type Config = z.infer<typeof ConfigSchema>;

/**
 * The options that an earlier release had, which OMH ignores: an upgrade that refused one would leave
 * its user with nothing checked. An option goes in when it is taken out, and only if ignoring it never
 * checks less. One that fails that test stays an error.
 */
const REMOVED = new Set([
  "small",
  "riskPaths",
  "nudge",
  "guards",
  "mask",
  "budget",
  "plan",
  "flags.mask",
  "flags.card",
  "flags.escalate",
  "flags.budget",
]);

export type ConfigResult = { kind: "ok"; config: Config } | { kind: "invalid"; error: string };

/** `error` is one line for the user, naming each key that is wrong. */
export function parseConfig(options: unknown): ConfigResult {
  const parsed = ConfigSchema.safeParse(withoutRemoved(options ?? {}));
  if (parsed.success) return { kind: "ok", config: parsed.data };
  const issues = parsed.error.issues.flatMap(describe);
  return { kind: "invalid", error: `OMH options are invalid: ${issues.join("; ")}` };
}

function withoutRemoved(value: unknown, prefix = ""): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !REMOVED.has(prefix + key))
      .map(([key, inner]) => [key, withoutRemoved(inner, `${prefix}${key}.`)])
  );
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
