// The debug log's one owner: `<git-common-dir>/omh/debug.log`, written only with `OMH_DEBUG=1`.
// OpenCode's TUI owns the terminal, so this file is where the adapter says what the host sent it.
import { join } from "node:path";
import { appendPrivate, omhDir } from "@omh/core";

/** Records one event with a few fields. Never throws, so a log line cannot break a hook. */
export type Log = (event: string, fields?: Record<string, unknown>) => void;

export const silent: Log = () => {};

export interface DebugLog extends Log {
  /** Resolves once every line logged so far is written. */
  flushed(): Promise<void>;
}

/** Outside a git repo OMH registers nothing, so there is nothing to log and nowhere to put it. */
export async function openDebugLog(directory: string): Promise<Log> {
  const dir = await omhDir(directory);
  return dir.kind === "ok" ? createDebugLog(join(dir.dir, "debug.log")) : silent;
}

/** One line per event, `<ISO time> <event> <JSON fields>`, appended in call order. */
export function createDebugLog(file: string, now: () => Date = () => new Date()): DebugLog {
  let written = Promise.resolve();
  const log = (event: string, fields: Record<string, unknown> = {}) => {
    const line = `${now().toISOString()} ${event} ${stringify(fields)}\n`;
    // A full disk loses the line, never the hook that logged it.
    written = written.then(() => appendPrivate(file, line)).catch(() => {});
  };
  return Object.assign(log, { flushed: () => written });
}

function stringify(fields: Record<string, unknown>): string {
  try {
    return JSON.stringify(fields);
  } catch (error) {
    return JSON.stringify({ unloggable: String(error) });
  }
}
