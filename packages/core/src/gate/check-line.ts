// Whether a shell line runs the project's check, and in a form whose exit code can speak for it. The
// receipt gate (#16) reads the Conductor's runs through it.
import { resolve } from "node:path";
import {
  changesShell,
  isPipe,
  type Part,
  partsOf,
  QUOTED,
  readsWhole,
  splitCommands,
  TAIL,
  wordsOf,
} from "./commands";

/**
 * How a line that counts runs the check, by what its exit code says:
 * - `plain`: the check alone, so the exit code is its own.
 * - `piped`: the check alone, into `tail`, so under `pipefail` the exit code is its own.
 * - `last`: the line ends in the check, through filters at most, so under `pipefail` an exit 0 is its
 *   pass. Any other may be a filter's, or a command's before the check, and proves nothing.
 */
export type Form = "plain" | "piped" | "last";

export interface MatchOptions {
  /** Where the line runs: the work tree's top level, as the host names it. */
  cwd: string;
  /** The same directory resolved through links. A leading `cd` counts only into one of the two. */
  root: string;
  /** The `checkMatch` option. */
  checkMatch?: string | undefined;
}

const CD = /^cd (?:"([^"]*)"|'([^']*)'|(\S+)) && /;
const REDIRECTS = /(?: (?:2>&1|1?> ?\/dev\/null))+$/;
/** Each runs another command, or hides the check's exit code. */
const UNSAFE = /[|;&`\n]|\$\(|\b(?:ba|z|k|da)?sh -c\b/;

/** `grep` stops at its first match, or after a few, with one of these: `-q`, `-l`, `-m 5`. */
const STOPS_EARLY = /^-(?!-)\w*[qlLm]|^--(?:quiet|silent|files-with|max-count)/;

/**
 * How `command` runs the check, if its exit code can speak for it. `plain` and `piped` are `[cd <root>
 * &&] <check> [2>&1] [>/dev/null]`, then for `piped`, one pipe into `tail` with at most a line or byte
 * count. `last` is what `endsInCheck` accepts. `checkMatch`, a regular expression, must match the whole
 * command, and accepts none of `|`, `;`, `&`, a backtick, `$(` or `sh -c`.
 */
export function matches(command: string, check: string, options: MatchOptions): Form | false {
  let rest = normalize(command);
  const cd = CD.exec(rest);
  if (cd) {
    const dir = resolve(options.cwd, cd[1] ?? cd[2] ?? cd[3] ?? "");
    if (dir !== options.cwd && dir !== options.root) return false;
    rest = rest.slice(cd[0].length);
  }
  if (isCheck(unpiped(rest), check, options.checkMatch)) return TAIL.test(rest) ? "piped" : "plain";
  // `rest` has lost the spaces that tell a heredoc's end from its body.
  return readsWhole(command) && endsInCheck(rest, check, options.checkMatch) ? "last" : false;
}

/** The check in a line that counts in `form`, without the commands, redirects and pipes around it. */
export function checkAlone(line: string, form: Form): string {
  const alone = normalize(line).replace(CD, "");
  if (form !== "last") return unpiped(alone);
  return unpiped(normalize(lastPipeline(partsOf(alone))[0]?.text ?? alone));
}

/**
 * Whether the last command of `line` is the check, or the check through filters, so that under
 * `pipefail` the line exits 0 only if the check ran and passed. The filters may not cut the check
 * short or write a file. What runs before it may edit the project, but not change the shell it runs
 * in, take it as a body, or still be running beside it.
 */
function endsInCheck(line: string, check: string, checkMatch: string | undefined): boolean {
  const parts = partsOf(line);
  const [run, ...filters] = lastPipeline(parts);
  const before = parts.slice(0, parts.length - 1 - filters.length);
  return (
    run !== undefined &&
    isCheck(unpiped(normalize(run.text)), check, checkMatch) &&
    filters.every(({ text }, at) => isFilter(text, at)) &&
    parts.at(-1)?.end !== "&" &&
    before.at(-1)?.end !== "||" &&
    before.every(({ text, end }) => end !== "&" && end !== "|&" && !changesShell(text)) &&
    !leavesBodyOpen(before) &&
    !pipeDecides(before)
  );
}

/** A command that starts with one of `words`, past what may stand before it. */
const startsWith = (words: string) =>
  new RegExp(`^(?:[({!\\s]|(?:do|then|else|elif|time)\\s)*(?:${words})\\b`);
const CONDITION = startsWith("if|elif|while|until");
const CONDITION_ENDS = /^(?:then|do)\b/;
const OPENS_BODY = startsWith("for|foreach|select|repeat|case|if|while|until");
/** Not `esac`, so no line with a `case` counts: its patterns hide the name of the command after them. */
const CLOSES_BODY = /^(?:done|fi|end)\b/;

/**
 * Whether a loop or condition is still open after `before`. The check is then its body, which may
 * never run: zsh takes `for f in $none; ./check` for a whole loop, and exits 0.
 */
function leavesBodyOpen(before: Part[]): boolean {
  const count = (word: RegExp) => before.filter(({ text }) => word.test(text)).length;
  return count(OPENS_BODY) !== count(CLOSES_BODY);
}

/**
 * Whether `pipefail` could change which commands run, by failing a pipe that `&&`, `||` or a
 * condition then reads. In `git log | head -1 && make`, `head` closes its pipe early, which fails
 * `git log`, and `make` never runs. Before a `;` or a newline nothing reads a pipe's exit code.
 */
function pipeDecides(before: Part[]): boolean {
  let piped = false;
  let inCondition = false;
  return before.some((part) => {
    if (CONDITION.test(part.text)) inCondition = true;
    else if (CONDITION_ENDS.test(part.text)) inCondition = false;
    if (isPipe(part)) {
      piped = true;
      return inCondition;
    }
    return piped && (part.end === "&&" || part.end === "||");
  });
}

/**
 * Whether `command` reads the pipe to its end. `head` closes it early, so it may not come first, right
 * after the check. `grep` reads a file instead when it names one after its pattern.
 */
function isFilter(command: string, at: number): boolean {
  const filter = command.replace(REDIRECTS, "");
  if (/[<>]/.test(filter.replace(QUOTED, ""))) return false;
  const words = wordsOf(filter);
  const [name, ...args] = words;
  if (name === "tail") return TAIL.test(`| ${words.join(" ")}`);
  if (name === "head") return at > 0;
  if (name !== "grep" && name !== "egrep") return false;
  // An option's number, as in `-A 3`, is no file.
  const named = args.filter((arg) => !/^(?:-|\d+$)/.test(arg));
  return named.length <= 1 && !args.some((arg) => STOPS_EARLY.test(arg));
}

/** The line's last command, with those piped into it. `|&` joins none: in ksh it is no pipe. */
const lastPipeline = (parts: Part[]): Part[] =>
  parts.slice(parts.findLastIndex(({ end }, at) => at < parts.length - 1 && end !== "|") + 1);

/** One of `line`'s commands is the check, in whatever form. */
export function runsCheck(line: string, check: string, options: MatchOptions): boolean {
  return splitCommands(line).some((command) =>
    isCheck(normalize(command).replace(REDIRECTS, ""), check, options.checkMatch)
  );
}

function isCheck(command: string, check: string, checkMatch: string | undefined): boolean {
  if (command === normalize(check)) return true;
  if (checkMatch === undefined || UNSAFE.test(command)) return false;
  return new RegExp(`^(?:${checkMatch})$`).test(command);
}

const unpiped = (command: string) => command.replace(TAIL, "").replace(REDIRECTS, "");

/** A newline ends a command, so it stays. */
const normalize = (command: string) => command.trim().replace(/[ \t]+/g, " ");
