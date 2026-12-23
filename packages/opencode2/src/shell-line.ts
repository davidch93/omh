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

export interface PlainCommand {
  /** As it stands in the line, which is how the host's rules see it. */
  typed: string;
  /** With its quotes removed, as the shell reads it. */
  read: string;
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
  let command = { typed: "", read: "" };
  const close = () => {
    const { typed, read } = command;
    if (read.trim() !== "") commands.push({ typed: typed.trim(), read: read.trim() });
    command = { typed: "", read: "" };
  };
  for (const { 0: text, groups = {} } of tokens) {
    const { blank, end, escaped, single, double, plain } = groups;
    if (end !== undefined) close();
    else {
      const word = escaped ?? single ?? double?.replace(/\\(.)/g, "$1") ?? plain;
      command.read += word ?? (blank === undefined ? "" : " ");
      command.typed += blank === undefined ? text : blank.replace(/#.*/, "");
    }
  }
  close();
  return commands;
}
