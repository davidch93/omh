// `exec` on OpenCode: OMH's own run of a shell line, in the session's environment, once the host's
// `shell` permission lets the Conductor run that line (#132).
import { AGENT, type HostPort, run, splitCommands } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { Log } from "./debug";
import { METADATA } from "./metadata";
import { SHELL } from "./rules";
import type { ShellEnvs } from "./shell-env";
import { commandsOf } from "./shell-line";

type Permissions = Pick<Plugin.Context["permission"], "assert" | "list" | "reply">;

/** Between two looks for a request that the host has yet to open. */
const LOOK_MS = 10;

export function createExec(
  permission: Permissions,
  shellEnvs: Pick<ShellEnvs, "of">,
  log: Log
): HostPort["exec"] {
  return async (command, { cwd, timeoutMs, signal, session }) => {
    const refused = await refusalOf(permission, command, session.id, signal);
    if (refused !== undefined) {
      log("exec", { session: session.id, refused });
      return { kind: "refused" };
    }
    const { env, inherit } = shellEnvs.of(session.id);
    // Which environment the run stood in, for the field to count (#108). Never its values.
    log("exec", { session: session.id, environment: inherit ? "server" : "session" });
    // One stream, in the order the command wrote it: `run` keeps stdout and stderr apart. The
    // shell by its path, since the session's `PATH` need not name its folder.
    const argv = shellArgv(`exec 2>&1\n${command}`);
    const result = await run(argv, { cwd, timeoutMs, signal, env, inherit });
    const output = result.stdout + result.stderr;
    const { exitCode, ms, timedOut } = result;
    return { kind: "ran", exitCode, output, ms, timedOut };
  };
}

const shellArgv = (script: string) => ["/bin/sh", "-c", script];

/**
 * Why OMH may not run `line`, or `undefined` when it may. The host asks the user where a rule says
 * so. Anything else that rejects refuses too, since nothing then allowed the run.
 */
async function refusalOf(
  permission: Permissions,
  line: string,
  sessionID: string,
  signal: AbortSignal
): Promise<string | undefined> {
  if (signal.aborted) return "aborted";
  const resources = resourcesOf(line);
  let settled = false;
  const asserted = permission
    .assert({
      sessionID,
      agent: AGENT.conductor,
      action: SHELL,
      resources,
      save: resources,
      metadata: METADATA,
    })
    .then(() => undefined, String)
    .finally(() => {
      settled = true;
    });
  await untilAborted(asserted, signal);
  // The host keeps an abandoned request open, and opens one a moment after `assert`, so an abort may
  // find none yet.
  while (!settled) {
    await rejectOwn(permission, sessionID);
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

/** Closes each request OMH has open in the session: one abort ends all its runs there. */
async function rejectOwn(permission: Permissions, sessionID: string): Promise<void> {
  for (const { id, metadata } of await permission.list({ sessionID })) {
    if (metadata?.source !== METADATA.source) continue;
    // It fails when the user has just answered, and then nothing is left to close.
    await permission.reply({ sessionID, requestID: id, decision: "reject" }).catch(() => {});
  }
}

/** What the host leaves out of a command's name: a `!`, and what opens a subshell or a group. */
const OPENING = /^(?:!\s+|[({]\s*)+/;

/**
 * What the host's shell tool asks for the same line: each command as typed, but no `cd`. It also names
 * what that tool passes over, such as an `export`, which can change what the next command runs. The
 * check may come from a repo that the user only cloned, so a line that isn't plain commands also asks
 * as a whole: what OMH reads in it is then a guess, and no rule for that lets the rest pass. `sh`
 * stands before the whole, or a rule such as `npm *` would match its start.
 */
export function resourcesOf(line: string): string[] {
  const plain = commandsOf(line)?.map(({ typed }) => typed);
  const commands = (plain ?? splitCommands(line))
    .map((command) => command.replace(OPENING, ""))
    .filter((command) => command !== "" && !/^cd(?:\s|$)/.test(command));
  return plain ? commands : [...commands, shellArgv(line).join(" ")];
}
