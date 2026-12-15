// Reading a shell line: its commands, as the shell would split them, the words of each, and whether
// it runs the project's check. The receipt gate (#16) and the ship guard (#19) both read a line
// through it.
import { resolve } from "node:path";

/** Two-character operators that end a command. `|&` pipes stderr too. */
const PAIRS: ReadonlySet<string> = new Set(["&&", "||", "|&"]);
const SINGLES: ReadonlySet<string> = new Set([";", "|", "&", "\n"]);

/** A heredoc from its `<<` to the line that ends it. The first group is the rest of the `<<` line. */
const HEREDOC = /(?<!<)(<<-?[ \t]*["'\\]?([\w.-]+).*)\n(?:.*\n)*?[ \t]*\2[ \t]*(?=[\n)]|$)/g;

/**
 * Each command of `script`, in order and trimmed: split on `&&`, `||`, `;`, `|`, a lone `&` and a
 * newline, none of them inside quotes or escaped. An `&` in a redirection, such as `2>&1` or `&>`,
 * splits nothing. A subshell, `$(…)` or backticks are not parsed, so a separator inside one splits
 * too: `(cd x && git push)` gives `(cd x` and `git push)`. A heredoc's body and a comment are not
 * commands, so they are left out: an apostrophe in one would otherwise quote the rest of the script.
 * A `\` at a line's end joins it to the next.
 */
export const splitCommands = (script: string): string[] => partsOf(script).map(({ text }) => text);

interface Part {
  /** The command. */
  text: string;
  /** The separator that ends it, or a comment. Empty for the last command, unless one follows it. */
  end: string;
}

function partsOf(script: string): Part[] {
  const line = script.replace(HEREDOC, "$1");
  const parts: Part[] = [];
  let start = 0;
  let i = 0;
  while (i < line.length) {
    const quoted = quotedEnd(line, i);
    if (quoted > i) {
      i = quoted;
      continue;
    }
    const width = separatorAt(line, i);
    if (width > 0) {
      parts.push({ text: line.slice(start, i), end: line.slice(i, i + width) });
      start = i + width;
    }
    i += Math.max(width, 1);
  }
  parts.push({ text: line.slice(start), end: "" });
  return parts
    .map(({ text, end }) => ({ text: text.replace(/\\\n/g, " ").trim(), end }))
    .filter(({ text }) => text !== "");
}

/**
 * Where the quoted text or escaped character that starts at `i` ends, or `i` when none starts
 * there. Inside double quotes and `$'…'` a backslash still escapes the next character; inside
 * single quotes nothing does.
 */
function quotedEnd(line: string, i: number): number {
  const char = line.charAt(i);
  if (char === "\\") return i + 2;
  if (char !== "'" && char !== '"') return i;
  const escapes = char === '"' || line.charAt(i - 1) === "$";
  let end = i + 1;
  while (end < line.length && line.charAt(end) !== char) {
    end += escapes && line.charAt(end) === "\\" ? 2 : 1;
  }
  return end + 1;
}

/** How many characters the separator at `i` takes, a comment's included, or 0 when none starts there. */
function separatorAt(line: string, i: number): number {
  if (PAIRS.has(line.slice(i, i + 2))) return 2;
  const char = line.charAt(i);
  // A comment runs to its line's end, even past a `\` there.
  if (char === "#" && /^[\s;&|()]?$/.test(line.charAt(i - 1))) {
    return `${line}\n`.indexOf("\n", i) - i;
  }
  if (!SINGLES.has(char)) return 0;
  if (char !== "&") return 1;
  // `>&2`, `<&0` and `&>file` redirect: they run no other command.
  const redirects = /[<>]/.test(line.charAt(i - 1)) || line.charAt(i + 1) === ">";
  return redirects ? 0 : 1;
}

/** What may stand before a command's name: a subshell's or a group's opening, and the keywords. */
const OPENING = /^(?:[({!\s]|(?:do|then|else|elif|if|while|until|time)\s)+/;
/** A `)` and a redirection end a word with no space before them: `git push) 2>&1`, `git push>log`. */
const WORD = /(?:"(?:\\.|[^"\\])*"|\$'(?:\\.|[^'\\])*'|'[^']*'|\\.|[^\s"'\\)<>])+/gs;
const QUOTED = /"((?:\\.|[^"\\])*)"|\$'((?:\\.|[^'\\])*)'|'([^']*)'|\\(.)/gs;
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

/**
 * The words of a command that `splitCommands` gave, quotes removed, from its name on: what opens a
 * subshell or a loop's body is cut, and so is each `VAR=x` before the name.
 */
export function wordsOf(command: string): string[] {
  const words = (command.replace(OPENING, "").match(WORD) ?? []).map((word) =>
    word.replace(QUOTED, "$1$2$3$4")
  );
  const name = words.findIndex((word) => !ASSIGNMENT.test(word));
  return name === -1 ? [] : words.slice(name);
}

/**
 * How many subshells a command that `splitCommands` gave opens and closes, outside quotes. A `$(…)`
 * split between commands counts as one, and a `$(…)` within the command is left out.
 */
export function subshellsOf(command: string): { opened: number; closed: number } {
  const bare = command.replace(QUOTED, "").replace(/\$\([^()]*\)/g, "");
  return { opened: bare.split("(").length - 1, closed: bare.split(")").length - 1 };
}

/** How a line that counts runs the check: alone, or piped into `tail`, which counts under `pipefail`. */
export type Form = "plain" | "piped";

export interface MatchOptions {
  /** Where the line runs: the work tree's top level, as the host names it. */
  cwd: string;
  /** The same directory resolved through links. A leading `cd` counts only into one of the two. */
  root: string;
  /** The `checkMatch` option. */
  checkMatch?: string | undefined;
}

const CD = /^cd (?:"([^"]*)"|'([^']*)'|(\S+)) && /;
/**
 * `tail` reads all its input and exits 0, so it neither cuts the check short nor fails a passing run.
 * `head` closes the pipe early, and `grep` fails when nothing matches, so neither counts.
 */
const TAIL = / ?\| ?tail(?: (?:-\d+|-[nc] ?\+?\d+|--(?:lines|bytes)=\+?\d+))?$/;
const REDIRECTS = /(?: (?:2>&1|1?> ?\/dev\/null))+$/;
/** Each runs another command, or hides the check's exit code. */
const UNSAFE = /[|;&`\n]|\$\(|\b(?:ba|z|k|da)?sh -c\b/;

/**
 * Whether `command` runs exactly the check, so its exit code is the check's: `[cd <root> &&] <check>
 * [2>&1] [>/dev/null]`, then for `piped`, one pipe into `tail` with at most a line or byte count.
 * `checkMatch`, a regular expression, must match the whole command, and accepts none of `|`, `;`,
 * `&`, a backtick, `$(` or `sh -c`.
 */
export function matches(command: string, check: string, options: MatchOptions): Form | false {
  let rest = normalize(command);
  const cd = CD.exec(rest);
  if (cd) {
    const dir = resolve(options.cwd, cd[1] ?? cd[2] ?? cd[3] ?? "");
    if (dir !== options.cwd && dir !== options.root) return false;
    rest = rest.slice(cd[0].length);
  }
  const piped = TAIL.test(rest);
  if (!isCheck(unpiped(rest), check, options.checkMatch)) return false;
  return piped ? "piped" : "plain";
}

/** The check in a line that `matches` counts, without the `cd`, redirects and pipe around it. */
export const checkAlone = (command: string): string => unpiped(normalize(command).replace(CD, ""));

/** One of `line`'s commands is the check, in whatever form. */
export function runsCheck(line: string, check: string, options: MatchOptions): boolean {
  return splitCommands(line).some((command) =>
    isCheck(normalize(command).replace(REDIRECTS, ""), check, options.checkMatch)
  );
}

/**
 * Whether `line` ends in a pipe into `tail`, in the form `matches` counts, and has no other pipe.
 * Then `pipefail` changes only what that pipe reports. With another it could stop the line: in
 * `git log | head -1 && git push | tail -5`, `head` closes its pipe early, which fails `git log`,
 * and the push never runs.
 */
export function endsInTail(line: string): boolean {
  const parts = partsOf(line);
  const last = wordsOf(parts.at(-1)?.text ?? "").join(" ");
  const pipes = parts.filter(({ end }) => end.startsWith("|") && end !== "||");
  return pipes.length === 1 && parts.at(-2)?.end === "|" && TAIL.test(`| ${last}`);
}

function isCheck(command: string, check: string, checkMatch: string | undefined): boolean {
  if (command === normalize(check)) return true;
  if (checkMatch === undefined || UNSAFE.test(command)) return false;
  return new RegExp(`^(?:${checkMatch})$`).test(command);
}

const unpiped = (command: string) => command.replace(TAIL, "").replace(REDIRECTS, "");

/** A newline ends a command, so it stays. */
const normalize = (command: string) => command.trim().replace(/[ \t]+/g, " ");
