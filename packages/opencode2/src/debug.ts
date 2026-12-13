// The debug log's one owner: `<git-common-dir>/omh/debug.log`, written only with `OMH_DEBUG=1`.
// OpenCode's TUI owns the terminal, so this file is where the adapter says what the host sent it.
import { appendFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type HostPort, omhDir, type Release } from "@omh/core";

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
  let written = mkdir(dirname(file), { recursive: true }).then(
    () => {},
    () => {}
  );
  const log = (event: string, fields: Record<string, unknown> = {}) => {
    const line = `${now().toISOString()} ${event} ${stringify(fields)}\n`;
    // A full disk or a removed directory loses the line, never the hook that logged it.
    written = written.then(() => appendFile(file, line)).catch(() => {});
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

/**
 * Holds every inbound hook with a handler that does nothing, so the log shows each one the host
 * sends even where no feature listens. The returned cleanup releases them, then runs `stop`.
 */
export async function observeHooks(host: HostPort, stop: () => Promise<void>): Promise<Release> {
  const released = await Promise.all([
    host.onUserPrompt(async () => {}),
    host.onToolBefore(async () => undefined),
    host.onToolAfter(async () => {}),
    host.onIdle(async () => {}),
    host.onContext((request) => request),
    host.onCompaction(async () => {}),
    host.onUsage(async () => {}),
  ]);
  return async () => {
    for (const release of released) await release();
    await stop();
  };
}
