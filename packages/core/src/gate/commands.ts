// Reading a shell line: its commands, as the shell would split them, and the words of each. The
// receipt gate reads the check (`check.ts`) and a run of it (`check-line.ts`, #16) through it, and
// the ship guard a push (`ship/line.ts`, #19).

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

export interface Part {
  /** The command. */
  text: string;
  /** The separator that ends it, or a comment. Empty for the last command, unless one follows it. */
  end: string;
}

export function partsOf(script: string): Part[] {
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
  if (startsComment(line, i)) return `${line}\n`.indexOf("\n", i) - i;
  if (!SINGLES.has(char)) return 0;
  if (char !== "&") return 1;
  // `>&2`, `<&0` and `&>file` redirect: they run no other command.
  const redirects = /[<>]/.test(line.charAt(i - 1)) || line.charAt(i + 1) === ">";
  return redirects ? 0 : 1;
}

/** A `#` starts a comment only at the start of a word. */
const startsComment = (line: string, i: number) =>
  line.charAt(i) === "#" && /^[\s;&|()]?$/.test(line.charAt(i - 1));

/**
 * One line of a script, without the comment that ends it. With a bracket or backtick still open
 * before the `#`, the line stays whole: the `#` may be text in there, as in `"$(grep "a #b" f)"`, and
 * a cut would break the command.
 */
export function withoutComment(line: string): string {
  let i = 0;
  let inWord = false;
  while (i < line.length && (inWord || !startsComment(line, i))) {
    const quoted = quotedEnd(line, i);
    // What follows a quoted or escaped character is in its word, as in `a\ #b`.
    inWord = quoted > i;
    i = Math.max(quoted, i + 1);
  }
  const command = line.slice(0, i).trimEnd();
  return closesAll(command) ? command : line;
}

/** Counted in quotes too, since a quote nested in a `$(…)` is not read as one. */
function closesAll(text: string): boolean {
  const count = (char: string) => text.split(char).length - 1;
  return count("(") === count(")") && count("{") === count("}") && count("`") % 2 === 0;
}

/** What may stand before a command's name: a subshell's or a group's opening, and the keywords. */
const OPENING = /^(?:[({!\s]|(?:do|then|else|elif|if|while|until|time)\s)+/;
/** A `)` and a redirection end a word with no space before them: `git push) 2>&1`, `git push>log`. */
const IN_WORD = String.raw`"(?:\\.|[^"\\])*"|\$'(?:\\.|[^'\\])*'|'[^']*'|\\.|&(?!>)|[^\s"'\\)<>&]`;
/** With its file descriptor and its target. */
const REDIRECTION = String.raw`(?:\d+|&)?(?:<<<|<<-?|<>|>>|>\||[<>])&?[ \t]*(?:\$\([^()]*\)|${IN_WORD})+`;
const WORDS = new RegExp(`${REDIRECTION}|((?:${IN_WORD})+)`, "gs");
export const QUOTED = /"((?:\\.|[^"\\])*)"|\$'((?:\\.|[^'\\])*)'|'([^']*)'|\\(.)/gs;
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;

/**
 * The words of a command that `splitCommands` gave, quotes removed, from its name on: what opens a
 * subshell or a loop's body is cut, and so is each `VAR=x` before the name. A redirection is none of
 * them, wherever it stands. An unquoted `$(…)` is split at its spaces.
 */
export function wordsOf(command: string): string[] {
  const words = [...command.replace(OPENING, "").matchAll(WORDS)].flatMap(([, word]) =>
    word === undefined ? [] : word.replace(QUOTED, "$1$2$3$4")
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

/**
 * Whether `splitCommands` reads `script` as the shell does. It looks loosely for a heredoc's end, and
 * splits inside a subshell, a `$(…)` and backticks. A command it takes for the script's own may then
 * be text, or run where its exit code goes nowhere: in `echo $(date; make | tail)` it is `echo`'s.
 */
export function readsWhole(script: string): boolean {
  return heredocsEnd(script) && partsOf(script).every(({ text }) => isWhole(text));
}

/** Neither a bracket nor a backtick is left open, quotes aside. */
function isWhole(command: string): boolean {
  const { opened, closed } = subshellsOf(command);
  return opened === closed && command.replace(QUOTED, "").split("`").length % 2 === 1;
}

/** A heredoc's `<<`, its `-` and its delimiter. */
const HEREDOC_OPENS = /(?<!<)<<(?!<)(-?)[ \t]*([^\s;|&<>()]+)/g;

/**
 * Each heredoc ends where the shell ends it: on a line that is its delimiter and nothing else, but
 * for tabs before it after `<<-`. With a space there, the shell takes the rest of the script as the
 * heredoc's body, runs none of it and exits 0. A `\` that ends the line before can do the same, and
 * one that ends the `<<` line makes the next a command, so neither is followed.
 */
function heredocsEnd(script: string): boolean {
  const lines = script.split("\n");
  const joined = (at: number) => lines[at]?.endsWith("\\") ?? false;
  for (let at = 0; at < lines.length; at += 1) {
    for (const [, dash, word = ""] of (lines[at] ?? "").matchAll(HEREDOC_OPENS)) {
      if (joined(at)) return false;
      const delimiter = word.replace(QUOTED, "$1$2$3$4");
      const ends = (line: string) => (dash ? line.replace(/^\t+/, "") : line) === delimiter;
      const end = lines.findIndex((line, i) => i > at && ends(line));
      if (end === -1 || joined(end - 1)) return false;
      at = end;
    }
  }
  return true;
}

/**
 * Builtins that change the shell the check then runs in, or end it, and words that run one given
 * after them. Besides these, an assignment and a function do it.
 */
const CHANGES_SHELL: ReadonlySet<string> = new Set(
  (
    "cd chdir pushd popd exit logout bye return exec eval source . trap alias function " +
    "command builtin noglob nocorrect " +
    "export unset declare typeset readonly set shopt setopt unsetopt emulate"
  ).split(" ")
);
const FUNCTION = /^[^\s"'=]+ ?\( ?\)/;
/** A redirection stands before the command's name, or the name is known only once the shell runs. */
const HIDES_NAME = /^(?:\d*[<>]|&>|"?[$`])/;

/** Whether `command` changes the shell that runs the next one, or may: what hides its name may. */
export function changesShell(command: string): boolean {
  const bare = command.replace(OPENING, "");
  if (ASSIGNMENT.test(bare) || FUNCTION.test(bare) || HIDES_NAME.test(bare)) return true;
  return CHANGES_SHELL.has(wordsOf(command)[0] ?? "");
}

/** It reads all its input and exits 0, so it neither cuts the check short nor fails a passing run. */
export const TAIL = / ?\| ?tail(?: (?:-\d+|-[nc] ?\+?\d+|--(?:lines|bytes)=\+?\d+))?$/;
export const isPipe = ({ end }: Part) => end === "|" || end === "|&";

/**
 * Whether `line` ends in a pipe into `tail`, in the form `TAIL` reads, and has no other pipe.
 * Then `pipefail` changes only what that pipe reports. With another it could stop the line: in
 * `git log | head -1 && git push | tail -5`, `head` closes its pipe early, which fails `git log`,
 * and the push never runs.
 */
export function endsInTail(line: string): boolean {
  const parts = partsOf(line);
  const last = wordsOf(parts.at(-1)?.text ?? "").join(" ");
  return parts.filter(isPipe).length === 1 && parts.at(-2)?.end === "|" && TAIL.test(`| ${last}`);
}

/**
 * Whether `line` can exit 0 though one of its commands failed: outside quotes, `$(…)` and backticks,
 * it joins commands with anything but `&&`, pipes, or sends one to the background. That includes
 * `&>`, which dash, `/bin/sh` on Debian and Ubuntu, reads as `&`.
 */
export function hidesExitCode(line: string): boolean {
  // Each quoted word stays a word, so a `#` after it, as in `"x"#`, starts no comment.
  const bare = withoutSubstitutions(line.replace(QUOTED, "_"));
  const ends = partsOf(bare).map(({ end }) => end);
  // Only the last command may end in a comment, or in nothing.
  const last = ends.pop() ?? "";
  const joined = ends.every((end) => end === "&&") && (last === "" || last.startsWith("#"));
  return !joined || bare.includes("&>");
}

/**
 * Whether `line` can run a command that `splitCommands` doesn't give as one: in a subshell, a `$(…)`,
 * backticks or a heredoc. A bracket in quotes, as in `pytest -m "not (slow or gpu)"`, runs none.
 */
export function hidesCommands(line: string): boolean {
  const quoted = [...line.matchAll(QUOTED)].map(([, double = ""]) => double);
  return quoted.some((text) => /\$\(|`/.test(text)) || /[(`]|<</.test(line.replace(QUOTED, "_"));
}

/** A `$(…)` or backticks with none inside. */
const SUBSTITUTION = /\$\([^()]*\)|`[^`]*`/g;

/** Each `$(…)` and backticks made one word, the innermost first, so a nested one goes too. */
function withoutSubstitutions(line: string): string {
  const bare = line.replace(SUBSTITUTION, "_");
  return bare === line ? line : withoutSubstitutions(bare);
}
