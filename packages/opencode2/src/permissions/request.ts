// Asks the host's permission for what the host doesn't ask by itself: OMH's own run of the check
// (#132), and a path outside the project in a helper's shell line (#134). The user's rules decide.
import type { Plugin } from "@opencode/plugin";
import { METADATA } from "../metadata";

export type Permission = Pick<Plugin.Context["permission"], "assert" | "list" | "reply">;

export interface Asked {
  sessionID: string;
  agent: string;
  action: string;
  /** What an `always` from the user saves, too. */
  resources: string[];
}

/** Between two looks for a request that the host has yet to open. */
const LOOK_MS = 10;

/**
 * Why the host doesn't allow `asked`, or `undefined` when it does. The host asks the user where a
 * rule says so. Anything else that rejects refuses too, since nothing then allowed it.
 */
export async function refusalOf(
  permission: Permission,
  asked: Asked,
  signal: AbortSignal
): Promise<string | undefined> {
  if (signal.aborted) return "aborted";
  let settled = false;
  const asserted = permission
    .assert({ ...asked, save: asked.resources, metadata: METADATA })
    .then(() => undefined, String)
    .finally(() => {
      settled = true;
    });
  await untilAborted(asserted, signal);
  // The host keeps an abandoned request open, and opens one a moment after `assert`, so an abort may
  // find none yet.
  while (!settled) {
    await rejectOwn(permission, asked.sessionID);
    await Promise.race([asserted, new Promise((resolve) => setTimeout(resolve, LOOK_MS))]);
  }
  return asserted;
}

/** Resolves once `pending` settles or `signal` aborts. */
async function untilAborted(pending: Promise<unknown>, signal: AbortSignal): Promise<void> {
  const aborted = Promise.withResolvers<void>();
  const abort = () => aborted.resolve();
  signal.addEventListener("abort", abort, { once: true });
  await Promise.race([pending, aborted.promise]);
  signal.removeEventListener("abort", abort);
}

/** Closes each request OMH has open in the session: one abort ends all it asks there. */
async function rejectOwn(permission: Permission, sessionID: string): Promise<void> {
  for (const { id, metadata } of await permission.list({ sessionID })) {
    if (metadata?.source !== METADATA.source) continue;
    // It fails when the user has just answered, and then nothing is left to close.
    await permission.reply({ sessionID, requestID: id, decision: "reject" }).catch(() => {});
  }
}
