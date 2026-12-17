// The project's check (#16): the `check` option, else the command its `AGENTS.md` or `CLAUDE.md`
// gives under a heading for it, else none, and the work is unverified.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "../config";
import { withoutComment } from "./commands";

/**
 * The project's instruction files, in the order OpenCode reads them: 2.5.1 loads `CLAUDE.md` beside
 * `AGENTS.md` unless its config turns that off, so a project with only `CLAUDE.md` names its check
 * there.
 */
const INSTRUCTIONS = ["AGENTS.md", "CLAUDE.md"] as const;

/** A heading with one of these names, in any case and at any level, holds the check. */
const HEADINGS: ReadonlySet<string> = new Set(["validation", "checks", "check", "testing"]);

/** Of those, the headings read before the rest. */
const EXPLICIT: ReadonlySet<string> = new Set(["checks", "check"]);

/**
 * Inline code is a command when it has two words or more, the first a plain name or a path, after
 * any `VAR=x`. Prose names paths, globs and code in backticks far more often than commands.
 */
const READS_AS_COMMAND = /^(?:[A-Za-z_]\w*=\S+ +)*[\w./-]+ +\S/;

/**
 * A fenced block holds the check only when its language names a shell, or nothing: a `ts` or
 * `json` block under `## Testing` shows how to write a test, and run as the check it fails forever.
 */
const SHELL_FENCES: ReadonlySet<string> = new Set([
  "",
  "sh",
  "bash",
  "zsh",
  "ksh",
  "fish",
  "shell",
  "console",
  "shellsession",
]);

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
/** The fence, then the first word of its info string: the block's language. */
const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)/;
/** As many backticks close it as open it, or the prose between two of them would read as code. */
const INLINE_CODE = /(`+)([^`]+)\1/g;

/**
 * The first instruction file that gives a check wins. Read at each call, so an edit to one counts
 * from the next run. A file that is missing or cannot be read gives no check.
 */
export async function resolveCheck(
  root: string,
  config: Pick<Config, "check">
): Promise<string | undefined> {
  if (config.check !== undefined) return config.check;
  for (const file of INSTRUCTIONS) {
    const check = checkIn(await readFile(join(root, file), "utf8").catch(() => ""));
    if (check !== undefined) return check;
  }
  return undefined;
}

type Block =
  | { kind: "heading"; level: number; name: string }
  | { kind: "fence"; shell: boolean; lines: string[] }
  | { kind: "line"; text: string };

/**
 * The first command of the first section, under a heading named for the check, that has one.
 * Sections headed Checks or Check are read first, then the others, each group in file order. In a
 * section, the first shell block's first command wins, else the first inline code that is more than
 * a comment, and only if it reads as a command: when it doesn't, the section gives none. A section
 * runs to the next heading of the same level or higher, so a heading nested inside it adds to it.
 */
function checkIn(markdown: string): string | undefined {
  const blocks = blocksOf(markdown);
  const named: { name: string; section: Block[] }[] = [];
  for (const [at, block] of blocks.entries()) {
    if (block.kind !== "heading" || !HEADINGS.has(block.name)) continue;
    const end = blocks.findIndex(
      (b, i) => i > at && b.kind === "heading" && b.level <= block.level
    );
    named.push({ name: block.name, section: blocks.slice(at + 1, end === -1 ? undefined : end) });
  }
  // A section headed Checks or Check is the user's own word for it, so it is read first.
  const sections = [
    ...named.filter((s) => EXPLICIT.has(s.name)),
    ...named.filter((s) => !EXPLICIT.has(s.name)),
  ];
  for (const { section } of sections) {
    const command = commandIn(section);
    if (command !== undefined) return command;
  }
  return undefined;
}

function commandIn(section: readonly Block[]): string | undefined {
  for (const block of section) {
    const command = block.kind === "fence" && block.shell ? firstCommand(block.lines) : undefined;
    if (command !== undefined) return command;
  }
  return inlineCommandIn(section);
}

function inlineCommandIn(section: readonly Block[]): string | undefined {
  for (const block of section) {
    if (block.kind !== "line") continue;
    for (const [, , code = ""] of block.text.matchAll(INLINE_CODE)) {
      // Nothing is left of a comment, such as Rust's `#[cfg(test)]`: run as the check, it would pass.
      const command = withoutComment(code.trim());
      if (command === "") continue;
      // The first code that is no command ends the search: a later one is a worse guess, and some
      // of those pass and prove nothing.
      return READS_AS_COMMAND.test(command) ? command : undefined;
    }
  }
  return undefined;
}

/** Headings, fenced blocks and other lines. A fence left open runs to the end of the file. */
function blocksOf(markdown: string): Block[] {
  const blocks: Block[] = [];
  let fence: { marker: string; lines: string[] } | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    if (fence !== undefined) {
      if (closes(line, fence.marker)) fence = undefined;
      else fence.lines.push(line);
      continue;
    }
    const opened = FENCE.exec(line);
    const marker = opened?.[1];
    if (marker !== undefined) {
      fence = { marker, lines: [] };
      const shell = SHELL_FENCES.has((opened?.[2] ?? "").toLowerCase());
      blocks.push({ kind: "fence", shell, lines: fence.lines });
      continue;
    }
    const heading = HEADING.exec(line);
    const level = heading?.[1]?.length;
    if (level === undefined) blocks.push({ kind: "line", text: line });
    else blocks.push({ kind: "heading", level, name: (heading?.[2] ?? "").toLowerCase() });
  }
  return blocks;
}

/** A closing fence uses the opening one's character, at least as many times, and nothing after. */
function closes(line: string, marker: string): boolean {
  const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
  return closing !== undefined && closing[0] === marker[0] && closing.length >= marker.length;
}

/**
 * The block's first line that runs something, with the lines a trailing `\` continues it onto:
 * blank lines and comments skipped, a `$ ` prompt cut. A comment after the command is cut too, or
 * the Conductor's run of the command alone would not match the check.
 */
function firstCommand(lines: readonly string[]): string | undefined {
  const commands = lines.map((line) => line.trim().replace(/^\$[ \t]+/, ""));
  const at = commands.findIndex((command) => command !== "" && !command.startsWith("#"));
  if (at === -1) return undefined;
  let command = withoutComment(commands[at] ?? "");
  for (const next of commands.slice(at + 1)) {
    if (!command.endsWith("\\")) break;
    command = withoutComment(`${command.slice(0, -1).trimEnd()} ${next}`);
  }
  return command;
}
