import { ToolRefusal } from "@omh/core";
import { z } from "zod";
import type { Log } from "./debug";

/**
 * `fn`'s result, or `fallback` once `fn` throws, with the error logged: an exception inside OMH never
 * reaches the host (rule 7). A throw from the idle hook would fail the user's run, one from the
 * context hook the request, and one from the compaction hook the compaction.
 */
export async function withHostSafety<T>(
  log: Log,
  hook: string,
  fallback: T,
  fn: () => Promise<T> | T
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    log("error", { hook, error: describe(error) });
    return fallback;
  }
}

/** As `withHostSafety`, for `execute.before`, but a `ToolRefusal` refuses the call, on purpose. */
export async function withRefusals<T>(
  log: Log,
  hook: string,
  fallback: T,
  fn: () => Promise<T>
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof ToolRefusal) throw error;
    log("error", { hook, error: describe(error) });
    return fallback;
  }
}

/** For the debug log: the stack where there is one. */
export function describe(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

/** For a reason core passes on to people: the message alone. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type Validate = <T>(type: string, schema: z.ZodType<T>, value: unknown) => T | undefined;

/** A payload that fails its schema is dropped, and logged the first time for each type. */
export function createValidator(log: Log): Validate {
  const reported = new Set<string>();
  return (type, schema, value) => {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    if (!reported.has(type)) {
      reported.add(type);
      log("invalid", { type, issues: z.prettifyError(parsed.error) });
    }
    return undefined;
  };
}
