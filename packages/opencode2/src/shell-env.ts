// The variables the host's shell tool sets on each command it runs, by release, as the host check
// measures them. OMH's own run of the check sets the same ones. Then the check is the same function
// of the tree whoever runs it: the same exit code, and the same output for the failure signature to
// compare. Left out: the shell's own variables, the session's id, and what the login shell's profile
// adds to `PATH`.
import { atLeast } from "./version";

/** Set on every release in the range. */
const ALWAYS = { AGENT: "1", OPENCODE: "1", OPENCODE_TERMINAL: "1" };

/** Before 2.6.4 the host set the terminal's type and passed every other variable through. */
const BEFORE_2_6_4 = { TERM: "xterm-256color" };

/** From 2.6.4 a command gets a terminal with no colour, pager, editor or prompt (anomalyco/opencode#72433). */
const FROM_2_6_4 = {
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
};

/**
 * What the shell tool of the release that reports `version` sets on a command. `aiAgent` is the
 * `AI_AGENT` the host process inherited, which the shell tool keeps: with none, it sets its own.
 */
export function shellEnv(
  version: string,
  aiAgent: string | undefined
): Readonly<Record<string, string>> {
  const fixed = atLeast(version, [2, 6, 4]) ? FROM_2_6_4 : BEFORE_2_6_4;
  return { ...ALWAYS, AI_AGENT: aiAgent ?? "opencode", ...fixed };
}
