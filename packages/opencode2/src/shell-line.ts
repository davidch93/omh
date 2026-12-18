// A shell line as plain commands, for an agent whose shell is an allowlist. It reads strictly: what
// it doesn't know makes the whole line unreadable, so nothing in one can hide. Core's
// `gate/commands.ts` reads loosely instead, to find a check or a push in a line of any shape.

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

/**
 * The commands of `line`, with their quotes removed, or `undefined` unless the line is plain commands
 * joined by `|`, `&&`, `||`, `;` or a newline. A redirect, an expansion, a subshell, a brace or a
 * lone `&` is not plain. An assignment or a loop's head reads as a command of its own.
 */
export function commandsOf(line: string): string[] | undefined {
  const tokens = [...line.matchAll(TOKEN)];
  if (tokens.reduce((length, [text]) => length + text.length, 0) !== line.length) return undefined;
  const commands = [""];
  for (const { groups = {} } of tokens) {
    const { blank, end, escaped, single, double, plain } = groups;
    if (end !== undefined) commands.push("");
    else {
      const text = escaped ?? single ?? double?.replace(/\\(.)/g, "$1") ?? plain;
      commands[commands.length - 1] += text ?? (blank === undefined ? "" : " ");
    }
  }
  return commands.map((command) => command.trim()).filter((command) => command !== "");
}
