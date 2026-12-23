// A shell line as plain commands, for a permission: an allowlisted agent's line, or OMH's own run. It
// reads strictly: what it doesn't know makes the whole line unreadable, so nothing in one can hide.
// Core's `gate/commands.ts` reads loosely instead, to find a check or a push in a line of any shape.

/**
 * One token, from where the last one ended. A `#` starts a comment after a blank or a separator, is
 * text inside a word, and is unreadable anywhere else. So is each `$` that a shell could expand: one in
 * double quotes may only end a pattern, as in `"foo$"` and `"a$|b"`.
 */
const TOKEN = new RegExp(
  [
    /(?<blank>[ \t]+(?:#[^\n]*)?|^#[^\n]*)/,
    /(?<end>(?:&&|\|[|&]?|[;\n])(?:#[^\n]*)?)/,
    /(?<joined>\\\n)/,
    /\\(?<escaped>[^\n])/,
    /'(?<single>[^']*)'/,
    /"(?<double>(?:\\[^\n]|\$(?=["\s|)])|[^"\\$`])*)"/,
    /(?<plain>[^\s'"\\`$(){}<>;|&#][^\s'"\\`$(){}<>;|&]*)/,
  ]
    .map((part) => part.source)
    .join("|"),
  "gy"
);

export interface Word {
  /** With its quotes removed, and before the shell expands anything in it. */
  text: string;
  /** Where in `text` its first unquoted `*`, `?` or `[` stands, or -1. */
  glob: number;
  /** It starts with an unquoted `~`, or with a `=`, which zsh expands to a command's file. */
  expands: boolean;
}

export interface PlainCommand {
  /** As it stands in the line, which is how the host's rules see it. */
  typed: string;
  /** Its words with one space between them, as the shell reads it. */
  read: string;
  words: Word[];
}

/** A command's first word, for a log that holds no argument: of an assignment, the name alone. */
export const nameOf = ({ words: [first] }: PlainCommand) => first?.text.replace(/=.*/s, "=") ?? "";

/** The name of each command of `line`, or of its first one alone where OMH can't read the line. */
export function namesIn(line: string): string[] {
  const commands = commandsOf(line);
  if (commands) return commands.map(nameOf);
  const first = /^\s*([\w./+-]+=?)/.exec(line)?.[1];
  return first === undefined ? [] : [first];
}

/**
 * The commands of `line`, or `undefined` unless the line is plain commands joined by `|`, `&&`, `||`,
 * `;` or a newline. A redirect, an expansion, a subshell, a brace or a lone `&` is not plain. An
 * assignment or a loop's head reads as a command of its own.
 */
export function commandsOf(line: string): PlainCommand[] | undefined {
  const tokens = [...line.matchAll(TOKEN)];
  if (tokens.reduce((length, [text]) => length + text.length, 0) !== line.length) return undefined;
  const commands: PlainCommand[] = [];
  let typed = "";
  let words: Word[] = [];
  let word: Word | undefined;
  const endWord = () => {
    if (word) words.push(word);
    word = undefined;
  };
  const endCommand = () => {
    endWord();
    const read = words.map(({ text }) => text).join(" ");
    if (words.length > 0) commands.push({ typed: typed.trim(), read, words });
    typed = "";
    words = [];
  };
  for (const { 0: text, groups = {} } of tokens) {
    const { blank, end, joined } = groups;
    if (end !== undefined) endCommand();
    else {
      typed += blank === undefined ? text : blank.replace(/#.*/, "");
      if (blank !== undefined) endWord();
      else if (joined === undefined) word = longer(word, groups);
    }
  }
  endCommand();
  return commands;
}

/** `word` with one more token of it, or the word that token starts. */
function longer(word: Word | undefined, token: Record<string, string | undefined>): Word {
  const { escaped, single, double, plain = "" } = token;
  const { text, glob, expands } = word ?? { text: "", glob: -1, expands: /^[~=]/.test(plain) };
  const at = plain.search(/[*?[]/);
  return {
    // In double quotes a backslash stays, unless it is before one of these.
    text: text + (escaped ?? single ?? double?.replace(/\\(["$`\\])/g, "$1") ?? plain),
    glob: glob < 0 && at >= 0 ? text.length + at : glob,
    expands,
  };
}
