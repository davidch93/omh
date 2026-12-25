// The project's check (#16): the `check` option, else the command its `AGENTS.md` or `CLAUDE.md`
// gives under a heading for it, else the one the user named when OMH asked (#127). With none, the work
// is unverified. Wherever it comes from, OMH runs it alone (#110).

import type { FeatureContext } from "../runtime/module";
import { hidesExitCode, splitCommands, wordsOf } from "../shell-line";
import { unpiped } from "./check-line";
import { commandsInFiles } from "./instructions";
import { readKept } from "./kept-check";

export type ResolvedCheck =
  | { kind: "command"; command: string; source: "option" | "section" | "kept" }
  /** The user said that the project has no check. */
  | { kind: "none" }
  /** Nothing names one, so a push has the user asked. */
  | {
      kind: "unnamed";
      /** The commands of a section that gives several, for the user to pick from. */
      offered: readonly string[];
      /** The one command that is named, when OMH can't take it as the check. */
      unusable?: string;
    };
export type NamedCheck = Extract<ResolvedCheck, { kind: "command" }>;
export type UnnamedCheck = Extract<ResolvedCheck, { kind: "unnamed" }>;

/**
 * Of several commands, none is the check (#115): the first is often only a part, such as `npm ci`, and
 * OMH can't tell a list to run from a choice of commands. An option or a section that names no usable
 * check doesn't hide the user's answer, or OMH would ask at each push for good. Read at each call, so
 * an edit to a file counts from the next run.
 */
export async function resolveCheck({
  root,
  dir,
  config,
}: Pick<FeatureContext, "root" | "dir" | "config">): Promise<ResolvedCheck> {
  const { check } = config;
  const named = check === undefined ? await commandsInFiles(root) : [check];
  const [only = "", another] = named;
  const command = another === undefined ? alone(only) : undefined;
  if (command !== undefined) {
    return { kind: "command", command, source: check === undefined ? "section" : "option" };
  }
  const kept = await readKept(dir);
  if (kept === null) return { kind: "none" };
  // Read like the others, since a person may have edited the file.
  const answer = kept === undefined ? undefined : alone(kept);
  if (answer !== undefined) return { kind: "command", command: answer, source: "kept" };
  const offered = [...new Set(named.flatMap((one) => alone(one) ?? []))];
  return { kind: "unnamed", offered, ...(named.length === 1 ? { unusable: only } : {}) };
}

/**
 * The check without what only moves its output, as `check-line.ts` reads a run of it: OMH's own run
 * has no `pipefail`, so in `npm test 2>&1 | tail -50` it would take `tail`'s exit code for the
 * check's. `undefined`, so no check, when what is left runs nothing or can still hide the check's
 * exit code.
 */
export function alone(check: string): string | undefined {
  const rest = unpiped(check.trim());
  return runsNothing(rest) || hidesExitCode(rest) ? undefined : rest;
}

/**
 * Words that check nothing, and that a user may start a message to the agent with, such as "set it to
 * npm test": the web app takes the answer to OMH's question in its chat box. `sh` can exit 0 on each but
 * `yes`, which never ends.
 */
const IN_PASSING: ReadonlySet<string> = new Set([
  "break",
  "cancel",
  "continue",
  "exit",
  "help",
  "return",
  "set",
  "wait",
  "yes",
]);

/** Only a comment, assignments or redirections, such as `CI=1`, on which `sh` exits 0, or such a word. */
const runsNothing = (line: string) =>
  splitCommands(line).every((command) => {
    const [name] = wordsOf(command);
    // In any case, since a file system may ignore it: macOS has a `/usr/bin/wait`, and runs it as `Wait`.
    return name === undefined || IN_PASSING.has(name.toLowerCase());
  });
