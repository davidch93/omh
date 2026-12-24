// `exec` on OpenCode: OMH's own run of a shell line, in the session's environment, once the host's
// `shell` permission lets the Conductor run that line (#132).
import { AGENT, type HostPort, run, splitCommands } from "@omh/core";
import type { Log } from "./debug";
import { type Permission, refusalOf } from "./permissions/request";
import { SHELL } from "./permissions/rules";
import { commandsOf } from "./permissions/shell-line";
import type { ShellEnvs } from "./shell-env";

export function createExec(
  permission: Permission,
  shellEnvs: Pick<ShellEnvs, "of">,
  log: Log
): HostPort["exec"] {
  return async (command, { cwd, timeoutMs, signal, session }) => {
    const conductor = { sessionID: session.id, agent: AGENT.conductor };
    const asked = { ...conductor, action: SHELL, resources: resourcesOf(command) };
    const refused = await refusalOf(permission, asked, signal);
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
