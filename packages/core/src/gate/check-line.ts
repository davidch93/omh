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
  TAIL,
  wordsOf,
} from "../commands";

/**
 * How a line that counts runs the check, by what its exit code says:
 * - `plain`: the check alone, so the exit code is its own.
 * - `piped`: the check alone, into `tail` or after the agent's own `set -o pipefail`, so under
 *   `pipefail` the exit code is its own.
 * - `last`: the line ends in the check, through filters at most, or in git commands `joined` to it. So
 *   under `pipefail` an exit 0 is its pass. Any other may be a filter's, or another command's, and
 *   proves nothing.
 */
export type Form = "plain" | "piped" | "last";

/** The run of the check in a line whose exit code can speak for it. */
export interface CountedRun {
  form: Form;
  /** The check alone, without the commands, redirects and pipes around it. */
  check: string;
  /**
   * With git commands after the check, the line to run in place of the one typed. One `&&` joins them
   * all to the check, so an exit 0 still means that the check passed, and after a pass they run as
   * typed.
   */
  joined?: string;
  /** One of those is an `add` or a `commit`, whose hook may change files the check has read. */
  records?: boolean;
}

export interface MatchOptions {
  /** Where the line runs: the work tree's top level, as the host names it. */
  cwd: string;
  /** The same directory resolved through links. A leading `cd` counts only into one of the two. */
  root: string;
  /** The `checkMatch` option. */
  checkMatch?: string | undefined;
}

/** What OMH itself puts before a line. Some models type it too. */
const PREFIX = /^\s*set[ \t]+-o[ \t]+pipefail[ \t]*(?:;|&&|\n)\s*/;
/**
 * A `cd` into the root before the check, as models often type it. Only a call at the root counts
 * (`receipts.ts`), so after a `;` or a newline, a `cd` that fails leaves the shell there too. A path
 * that the shell expands, as in `~/..`, `"$S/.."` or `{a/b,c}/../..`, may lead anywhere, so none counts.
 */
const CD = /^cd (?:"([^"$`\\]*)"|'([^']*)'|(?!~)([^\s;&|<>(){*?[$`"'\\]+)) ?(?:&&|;(?!;)|\n)\s*/;
const REDIRECTS = /(?: (?:2>&1|1?> ?\/dev\/null))+$/;
/** Each runs another command, or hides the check's exit code. */
const UNSAFE = /[|;&`\n]|\$\(|\b(?:ba|z|k|da)?sh -c\b/;

/** `grep` stops at its first match, or after a few, with one of these: `-q`, `-l`, `-m 5`. */
const STOPS_EARLY = /^-(?!-)\w*[qlLm]|^--(?:quiet|silent|files-with|max-count)/;

/**
 * The run of the check in `line`, if its exit code can speak for it: in the whole line, or in the line
 * up to the git commands that end it.
 */
export function countedRun(
  line: string,
  check: string,
  options: MatchOptions
): CountedRun | undefined {
  const after: GitCommand[] = [];
  let head = line;
  for (;;) {
    const run = judged(head, check, options);
    if (run !== undefined) return after.length === 0 ? run : joinedTo(head, run, after);
    const last = lastGit(head);
    if (last === undefined) return undefined;
    after.unshift(last);
    head = last.before;
  }
}

/**
 * How `line` itself runs the check. `plain` and `piped` are `[cd <root> &&] <check> [2>&1]
 * [>/dev/null]`, with `;` or a newline in place of that `&&` too, then for `piped`, one pipe into
 * `tail` with at most a line or byte count. `last` is what `lastRun` reads.
 */
function judged(line: string, check: string, options: MatchOptions): CountedRun | undefined {
  const typed = line.replace(PREFIX, "");
  const rest = withoutCd(normalize(typed), options);
  const alone = unpiped(rest);
  if (isCheck(alone, check, options.checkMatch)) {
    // A shell without the option fails the prefix itself, which `plain` would take for the check.
    const piped = TAIL.test(rest) || typed !== line;
    return { form: piped ? "piped" : "plain", check: alone };
  }
  // `rest` has lost the spaces that tell a heredoc's end from its body.
  const run = readsWhole(typed) ? lastRun(rest, check, options.checkMatch) : undefined;
  return run === undefined ? undefined : { form: "last", check: run };
}

/**
 * `line` without a `cd` into the root before the check. One that leads elsewhere stays, for the check
 * may start with it, as `cd web && npm test` does. Before any other check, `lastRun` refuses it.
 */
function withoutCd(line: string, options: MatchOptions): string {
  const cd = CD.exec(line);
  if (cd === null) return line;
  const dir = resolve(options.cwd, cd[1] ?? cd[2] ?? cd[3] ?? "");
  return dir === options.cwd || dir === options.root ? line.slice(cd[0].length) : line;
}

/**
 * The run in `head` with the git commands `after` it, joined by one `&&`. Between them each keeps the
 * separator it was typed with: in `git add a ignored; git commit`, `add` exits 1, and an `&&` would
 * skip the commit. Gives none where a git command could still be skipped after a pass:
 * - `head` ends in a comment or in the word that closes a heredoc, which would take in the `&&`.
 * - `head` ends in a filter other than `tail`: in `check | grep error`, `grep` finds none and exits 1.
 * - An `&&` follows a git command piped into `tail`: `pipefail` lets that command's failure stop it.
 */
function joinedTo(
  head: string,
  { check }: CountedRun,
  after: readonly GitCommand[]
): CountedRun | undefined {
  const endsInRun = partsOf(head).at(-1)?.end === "" && unpiped(normalize(head)).endsWith(check);
  const readsPipe = after.some(
    ({ text }, at) => TAIL.test(text) && after[at + 1]?.separator === " && "
  );
  if (!endsInRun || readsPipe) return undefined;
  const list = after
    .map(({ text, separator }, at) => (at === 0 ? text : separator + text))
    .join("");
  const grouped = after.slice(1).some(({ separator }) => separator === "; ");
  const joined = `${head} && ${grouped ? `{ ${list}; }` : list}`;
  return { form: "last", check, joined, records: after.some(({ records }) => records) };
}

/** The braces that `joinedTo` puts around git commands. */
const GROUPED = / && \{ (git .*); \}$/s;

/**
 * Whether a shell ends with its run of the check, by its line as the host runs it: one that counts, with
 * what OMH put before it and around its git commands. One that goes on to start a server doesn't. A `cd`
 * before it may lead anywhere, since the host doesn't list the shell's folder (#164).
 */
export function endsInCheck(line: string, check: string, options: MatchOptions): boolean {
  const sent = line.replace(PREFIX, "");
  // The check may hold such braces, or such a `cd`, itself.
  const typed = [sent, sent.replace(GROUPED, " && $1")];
  return [...typed, ...typed.map((one) => one.replace(CD, ""))].some(
    (one) => countedRun(one, check, options) !== undefined
  );
}

interface GitCommand {
  /** The command, with its pipe into `tail` if it has one. */
  text: string;
  /** What separates it from the line before it. A newline does what `;` does. */
  separator: " && " | "; ";
  before: string;
  records: boolean;
}

/** A word that runs nothing, opens nothing and writes no file. Quotes may hold a separator. */
const WORD = String.raw`(?:[^\s;|&<>(){}$\x60"'\\#]|'[^']*'|"(?:\\.|[^"$\x60\\])*")+`;
const LAST_GIT = new RegExp(
  String.raw`(?<!\\)(;|&&|\n)\s*(git[ \t]+(status|diff|log|show|add|commit)(?:[ \t]+${WORD})*)$`,
  "s"
);
const RECORDS: ReadonlySet<string> = new Set(["add", "commit"]);
/** The one option of these commands that writes a file. */
const WRITES = /^--output(?:=|$)/;

/**
 * The git command that ends `line`, if it may follow the check: it only reads, or records what is
 * there. A separator inside quotes can match too, but `before` then ends in an open quote, and no
 * longer in the check.
 */
function lastGit(line: string): GitCommand | undefined {
  const text = line.trimEnd();
  const tail = TAIL.exec(text)?.[0] ?? "";
  const found = LAST_GIT.exec(text.slice(0, text.length - tail.length));
  if (found === null) return undefined;
  const [, typed, command = "", name = ""] = found;
  if (wordsOf(command).some((word) => WRITES.test(word))) return undefined;
  const before = text.slice(0, found.index).trimEnd();
  const separator = typed === "&&" ? " && " : "; ";
  return { text: command + tail, separator, before, records: RECORDS.has(name) };
}

/**
 * The run of the check that ends `line`, through filters at most, so that under `pipefail` the line
 * exits 0 only if the check ran and passed. The filters may not cut the check short or write a file.
 * What runs before it may edit the project, but not change the shell it runs in, take it as a body, or
 * still be running beside it.
 */
function lastRun(line: string, check: string, checkMatch: string | undefined): string | undefined {
  const parts = partsOf(line);
  const [, ...filters] = lastPipeline(parts);
  const found = runEndingAt(parts, parts.length - 1 - filters.length, check, checkMatch);
  if (found === undefined) return undefined;
  const before = parts.slice(0, found.from);
  const joint = before.at(-1)?.end;
  const counts =
    filters.every(({ text }, at) => isFilter(text, at)) &&
    parts.at(-1)?.end !== "&" &&
    joint !== "||" &&
    joint !== "|" &&
    before.every(({ text, end }) => end !== "&" && end !== "|&" && !changesShell(text)) &&
    !leavesBodyOpen(before) &&
    !pipeDecides(before);
  return counts ? found.run : undefined;
}

/**
 * The run of the check whose last command is the part `at`, and the part it starts from: the check may
 * be several commands itself, joined by `&&` (#115).
 */
function runEndingAt(
  parts: Part[],
  at: number,
  check: string,
  checkMatch: string | undefined
): { from: number; run: string } | undefined {
  let run = "";
  for (let from = at; from >= 0; from -= 1) {
    const command = normalize(parts[from]?.text ?? "");
    run = from === at ? unpiped(command) : `${command} && ${run}`;
    if (isCheck(run, check, checkMatch)) return { from, run };
    if (parts[from - 1]?.end !== "&&") return undefined;
  }
  return undefined;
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

/** `line` runs the check, in whatever form. */
export function runsCheck(line: string, check: string, options: MatchOptions): boolean {
  const parts = partsOf(line);
  return parts.some((_, at) => runEndingAt(parts, at, check, options.checkMatch) !== undefined);
}

/**
 * `checkMatch`, a regular expression, must match the whole command, and accepts none of `|`, `;`, `&`, a
 * backtick, `$(` or `sh -c`.
 */
function isCheck(command: string, check: string, checkMatch: string | undefined): boolean {
  if (command === normalize(check)) return true;
  if (checkMatch === undefined || UNSAFE.test(command)) return false;
  return new RegExp(`^(?:${checkMatch})$`).test(command);
}

/**
 * `command` without the one pipe into `tail` and the redirections of its output that end it. Under
 * `pipefail` neither changes its exit code. `check.ts` drops the same from the check.
 */
export const unpiped = (command: string) => command.replace(TAIL, "").replace(REDIRECTS, "");

/** A newline ends a command, so it stays. */
const normalize = (command: string) => command.trim().replace(/[ \t]+/g, " ");
