// Asks the user which command checks the project, for a push that nothing else can settle (#127), and
// keeps the answer for the repo. `judge.ts` then reads the push again, so an answer is judged like a
// check that the project names itself.
import { alone, resolveCheck } from "../gate/check";
import { keepCheck, keptFile } from "../gate/kept-check";
import type { Answer, Notice, Question } from "../host/types";
import type { ModuleContext } from "../runtime/module";
import { createShare } from "../share";
import { COMMAND_CHARS, cut, oneLine } from "../text";
import { CANCEL, PUSH, WHICH_CHECK } from "./verdict";

export type Named =
  /** The repo has its answer: a command, or that there is no check. */
  | { kind: "kept" }
  /** This push goes without a check, and the next one asks again. */
  | { kind: "once" }
  /** The push may not run. `aborted`: the call was dropped while the user was asked. */
  | { kind: "refused" | "aborted"; question: string; answer: Answer };

export type NameCheck = (session: string, signal: AbortSignal) => Promise<Named>;

/** Two pushes of one session at once, such as a push and its PR, share the question. */
export function createNameCheck(ctx: ModuleContext): NameCheck {
  const share = createShare<Named>();
  return (session, signal) => share(session, signal, () => nameCheck(ctx, session, signal));
}

async function nameCheck(ctx: ModuleContext, session: string, signal: AbortSignal): Promise<Named> {
  // Read here and not by the caller, whose look at the push may be from before another one's answer.
  const check = await resolveCheck(ctx);
  if (check.kind !== "unnamed") return { kind: "kept" };
  const ask = async (unusable?: string) => {
    const question = whichCheck(check.offered, unusable);
    const answer = await ctx.host.ask({ id: session }, question, { signal });
    return { question: question.text, answer, read: readAnswer(answer) };
  };
  let asked = await ask(check.unusable);
  if (asked.read.kind === "unusable") asked = await ask(asked.read.command);
  const { read, question, answer } = asked;
  // Even one that came just then: nobody waits for the push any more.
  if (signal.aborted) return { kind: "aborted", question, answer: { kind: "dismissed" } };
  if (read.kind === "once") return read;
  if (read.kind !== "keep") return { kind: "refused", question, answer };
  await keepCheck(ctx.dir, read.command, ctx.now());
  // After an interrupt, a notice would restart the run the user stopped.
  if (!signal.aborted) await ctx.host.postNotice({ id: session }, kept(read.command, ctx.dir));
  return { kind: "kept" };
}

const ONCE = { ...PUSH, label: "Push this once without a check" };
const NONE = { id: "none", label: "No check in this project" };
/** The options that are no command. */
const WORDS = [ONCE, NONE, CANCEL];
/** More would push the other answers out of sight. */
const OFFERED = 3;

/**
 * The first option keeps nothing, since a bare Enter in the TUI picks it: the check would be off for
 * good, or be the first of a list, such as `npm ci`. A command's option has the command itself as its
 * id, so one picked reads as one typed.
 */
export function whichCheck(offered: readonly string[], unusable?: string): Question {
  const why = unusable
    ? `OMH can't take \`${cut(unusable, COMMAND_CHARS)}\` as the check: its exit code doesn't say whether it passed. `
    : "";
  const join = offered.length > 1 ? " To run several, type them joined by `&&`." : "";
  return {
    title: "a push needs this project's check",
    text: `${why}${WHICH_CHECK}${join}`,
    options: [
      ONCE,
      ...offered.slice(0, OFFERED).map((command) => ({ id: command, label: oneLine(command) })),
      NONE,
      CANCEL,
    ],
  };
}

type Read =
  | { kind: "keep"; command: string | null }
  | { kind: "once" }
  | { kind: "no" }
  | { kind: "unusable"; command: string };

/** A command typed as Markdown has it. With the backticks, `sh` would run what the command prints. */
const INLINE_CODE = /^`+([^`]+)`+$/;

/**
 * An option's id or label, typed in any case, means that option. Kept as the check, `Cancel` would let
 * the push out: macOS runs its `/usr/bin/cancel`, which exits 0.
 */
function readAnswer(answer: Answer): Read {
  if (answer.kind === "dismissed") return { kind: "no" };
  const said = answer.kind === "option" ? answer.id : answer.text.trim();
  const word = WORDS.find(({ id, label }) =>
    [id, label.toLowerCase()].includes(said.toLowerCase())
  );
  if (word === NONE) return { kind: "keep", command: null };
  if (word === ONCE) return { kind: "once" };
  if (word === CANCEL) return { kind: "no" };
  const typed = said.replace(INLINE_CODE, "$1");
  const command = alone(typed);
  return command === undefined ? { kind: "unusable", command: typed } : { kind: "keep", command };
}

/** The user sees what OMH took from their answer, and the Conductor learns which command to run. */
function kept(command: string | null, dir: string): Notice {
  if (command === null) {
    return {
      label: `OMH ▸ no check in this repo from now on: your answer is in ${keptFile(dir)}`,
      text: "The user said that this project has no check, so OMH asks for none before a push.",
    };
  }
  return {
    label: `OMH ▸ this repo's check is now ${cut(command, COMMAND_CHARS)}`,
    text:
      `The user named the command that checks this project: \`${command}\`. OMH keeps their answer ` +
      "for this repo, and a run of that command counts as the check from now on.",
  };
}
