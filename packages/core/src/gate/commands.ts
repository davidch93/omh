// A shell line's commands, read as the shell would split them. The receipt gate (#16) and the ship
// guard (#19) both read a line through it.

/** Two-character operators that end a command. `|&` pipes stderr too. */
const PAIRS: ReadonlySet<string> = new Set(["&&", "||", "|&"]);
const SINGLES: ReadonlySet<string> = new Set([";", "|", "&", "\n"]);

/**
 * Each command of `line`, in order and trimmed: split on `&&`, `||`, `;`, `|`, a lone `&` and a
 * newline, none of them inside quotes or escaped. An `&` in a redirection, such as `2>&1` or `&>`,
 * splits nothing. A subshell or `$(…)` stays inside the command that holds it.
 */
export function splitCommands(line: string): string[] {
  const commands: string[] = [];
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
      commands.push(line.slice(start, i));
      start = i + width;
    }
    i += Math.max(width, 1);
  }
  commands.push(line.slice(start));
  return commands.map((command) => command.trim()).filter((command) => command !== "");
}

/**
 * Where the quoted text or escaped character that starts at `i` ends, or `i` when none starts
 * there. Inside double quotes a backslash still escapes the next character; inside single quotes
 * nothing does.
 */
function quotedEnd(line: string, i: number): number {
  const char = line.charAt(i);
  if (char === "\\") return i + 2;
  if (char !== "'" && char !== '"') return i;
  let end = i + 1;
  while (end < line.length && line.charAt(end) !== char) {
    end += char === '"' && line.charAt(end) === "\\" ? 2 : 1;
  }
  return end + 1;
}

/** How many characters the separator at `i` takes, or 0 when none starts there. */
function separatorAt(line: string, i: number): number {
  if (PAIRS.has(line.slice(i, i + 2))) return 2;
  const char = line.charAt(i);
  if (!SINGLES.has(char)) return 0;
  if (char !== "&") return 1;
  // `>&2`, `<&0` and `&>file` redirect: they run no other command.
  const redirects = /[<>]/.test(line.charAt(i - 1)) || line.charAt(i + 1) === ">";
  return redirects ? 0 : 1;
}
