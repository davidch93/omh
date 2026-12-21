// The environment the host's shell tool gives a command, which OMH's own run of the check gets too.
// Then the check is the same function of the tree whoever runs it: the same exit code, and the same
// output for the failure signature to compare (#108).
//
// The host builds it in three steps, the same on 2.5.1 to 2.6.6: the session's environment, which
// the TUI and `opencode run` replace with their own for each session they open, or else the
// server's; then the variables its shell sets on every command, by release; then, after the
// `shell` `create.before` hook, the shell tool's own. OMH reads the first two at that hook, for
// each session's latest shell call, and adds the third. Before a session's first shell call it has
// only the server's environment and the release's variables.
import type { Release } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import { z } from "zod";
import type { Log } from "./debug";
import type { Validate } from "./safety";
import { released, remember, shared } from "./shared";
import { atLeast } from "./version";

type Env = Readonly<Record<string, string>>;

/** Before 2.6.4 the host's shell sets the terminal's type, and passes every other variable through. */
const BEFORE_2_6_4: Env = { TERM: "xterm-256color", OPENCODE_TERMINAL: "1" };

/** From 2.6.4, a terminal with no colour, pager, editor or prompt (anomalyco/opencode#72433). */
const FROM_2_6_4: Env = {
  TERM: "dumb",
  NO_COLOR: "1",
  COLORTERM: "",
  PAGER: "cat",
  GIT_PAGER: "cat",
  GH_PAGER: "cat",
  GIT_TERMINAL_PROMPT: "0",
  GIT_EDITOR: "false",
  GIT_SEQUENCE_EDITOR: "false",
  DEBIAN_FRONTEND: "noninteractive",
  CARGO_TERM_PROGRESS_WHEN: "never",
  PIP_NO_INPUT: "1",
  PIP_PROGRESS_BAR: "off",
  OPENCODE_TERMINAL: "1",
};

/** What OMH reads of `create.before`'s input: the line the host is about to run, and its environment. */
const ShellCreateSchema = z.object({
  command: z.string(),
  env: z.record(z.string(), z.string().optional()),
});

/** Sessions whose environment is kept: past it, the oldest one's run falls back. */
const SESSIONS_KEPT = 64;
/** Lines awaiting their `create.before`: a call that never runs leaves one behind. */
const LINES_KEPT = 64;

/**
 * What the shell tool sets once `create.before` has run: it keeps an `AI_AGENT` that is set. It also
 * sets the session's id, and puts ripgrep's folder at the end of `PATH`, which OMH's run leaves out.
 */
export function withToolVariables(env: Readonly<Record<string, string | undefined>>): Env {
  return { ...defined(env), AGENT: "1", OPENCODE: "1", AI_AGENT: env.AI_AGENT || "opencode" };
}

/**
 * What OMH's run sets on the server's environment before it has seen a shell call of the session: the
 * variables of the release that reports `version`, and the shell tool's. `aiAgent` is the server's.
 */
export function fallbackVariables(version: string, aiAgent: string | undefined): Env {
  const fixed = atLeast(version, [2, 6, 4]) ? FROM_2_6_4 : BEFORE_2_6_4;
  return withToolVariables({ ...fixed, AI_AGENT: aiAgent });
}

export interface ShellEnvs {
  /** Holds `create.before`, which reads the environment the host gives each shell call. */
  hold(): Promise<Release>;
  /** A shell line `execute.before` let through, as the host will run it for `session`. */
  sent(session: string, line: string): void;
  /** How OMH's run stands in for `session`'s commands: `env`, on the server's environment or alone. */
  of(session: string): { env: Env; inherit: boolean };
}

export interface ShellEnvDeps {
  version: string;
  /** The server's `AI_AGENT`, which the plugin entry reads. */
  aiAgent: string | undefined;
  validate: Validate;
  log: Log;
}

export function createShellEnvs(
  host: Pick<Plugin.Context, "shell">,
  { version, aiAgent, validate, log }: ShellEnvDeps
): ShellEnvs {
  /** The session of each line sent, until its `create.before`. A line sent twice is the latest's. */
  const lines = new Map<string, string>();
  /** The environment of each session's latest shell call, as `create.before` read it. */
  const seen = new Map<string, Env>();
  const fallback = fallbackVariables(version, aiAgent);

  const onCreate = (payload: unknown) => {
    const input = validate("shell.create.before", ShellCreateSchema, payload);
    if (!input) return;
    // A line no hook let through, such as the user's own `!` command, says nothing of a session.
    const session = lines.get(input.command);
    if (session === undefined) return;
    lines.delete(input.command);
    // A copy: the shell tool adds its own variables to this object next.
    remember(seen, session, defined(input.env), SESSIONS_KEPT);
  };

  // Without the hook OMH's run falls back, and the tool hooks it is held with still hold.
  const hold = shared(async () => {
    try {
      return await released(host.shell.hook("create.before", onCreate));
    } catch (error) {
      log("error", { hook: "shell.create.before", error: String(error) });
      return async () => {};
    }
  });

  return {
    hold,
    sent: (session, line) => remember(lines, line, session, LINES_KEPT),
    of: (session) => {
      const env = seen.get(session);
      return env
        ? { env: withToolVariables(env), inherit: false }
        : { env: fallback, inherit: true };
    },
  };
}

function defined(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const set = Object.entries(env).filter((entry): entry is [string, string] => {
    return entry[1] !== undefined;
  });
  return Object.fromEntries(set);
}
