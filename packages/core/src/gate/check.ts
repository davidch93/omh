// The project's check (#16): the `check` option, else the command its `AGENTS.md` or `CLAUDE.md`
// gives under a heading for it, else the one the user named when OMH asked (#127). With none, the work
// is unverified. Wherever it comes from, OMH runs it alone (#110).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { hidesExitCode, splitCommands, withoutComment, wordsOf } from "../commands";
import type { FeatureContext } from "../runtime/module";
import { unpiped } from "./check-line";
import { readKept } from "./kept-check";

export type ResolvedCheck =
  | { kind: "command"; command: string; source: "option" | "section" | "kept" }
  /** The user said that the project has no check. */
  | { kind: "none" }
  /** Nothing names one, so a push has the user asked. */
  | {
      kind: "unnamed";
      /** The commands of a section that gives several, for the user to pick from. */
      offered: readonly string[];
      /** The one command that is named, when OMH can't take it as the check. */
      unusable?: string;
    };
export type NamedCheck = Extract<ResolvedCheck, { kind: "command" }>;
export type UnnamedCheck = Extract<ResolvedCheck, { kind: "unnamed" }>;

/**
 * The project's instruction files, in the order OpenCode reads them: 2.5.1 loads `CLAUDE.md` beside
 * `AGENTS.md` unless its config turns that off, so a project with only `CLAUDE.md` names its check
 * there.
 */
const INSTRUCTIONS = ["AGENTS.md", "CLAUDE.md"] as const;

/** A heading with one of these names, in any case and at any level, holds the check. */
const HEADINGS: ReadonlySet<string> = new Set(["validation", "checks", "check", "testing"]);

/** Of those, the ones that name it outright: read first, wherever they stand in the file. */
const EXPLICIT: ReadonlySet<string> = new Set(["checks", "check"]);

/**
 * Inline code is a command when it has two words or more, the first a plain name or a path, after
 * any `VAR=x`. Prose also puts paths, globs and code in backticks, and some of them pass when run.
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
 * Of several commands, none is the check (#115): the first is often only a part, such as `npm ci`, and
 * OMH can't tell a list to run from a choice of commands. An option or a section that names no usable
 * check doesn't hide the user's answer, or OMH would ask at each push for good. Read at each call, so
 * an edit to a file counts from the next run.
 */
export async function resolveCheck({
  root,
  dir,
  config,
}: Pick<FeatureContext, "root" | "dir" | "config">): Promise<ResolvedCheck> {
  const { check } = config;
  const named = check === undefined ? await commandsInFiles(root) : [check];
  const [only = "", another] = named;
  const command = another === undefined ? alone(only) : undefined;
  if (command !== undefined) {
    return { kind: "command", command, source: check === undefined ? "section" : "option" };
  }
  const kept = await readKept(dir);
  if (kept === null) return { kind: "none" };
  // Read like the others, since a person may have edited the file.
  const answer = kept === undefined ? undefined : alone(kept);
  if (answer !== undefined) return { kind: "command", command: answer, source: "kept" };
  const offered = [...new Set(named.flatMap((one) => alone(one) ?? []))];
  return { kind: "unnamed", offered, ...(named.length === 1 ? { unusable: only } : {}) };
}

/** What the first instruction file that gives any gives. One that cannot be read gives none. */
async function commandsInFiles(root: string): Promise<string[]> {
  for (const file of INSTRUCTIONS) {
    const commands = commandsIn(await readFile(join(root, file), "utf8").catch(() => ""));
    if (commands.length > 0) return commands;
  }
  return [];
}

/**
 * The check without what only moves its output, as `check-line.ts` reads a run of it: OMH's own run
 * has no `pipefail`, so in `npm test 2>&1 | tail -50` it would take `tail`'s exit code for the
 * check's. `undefined`, so no check, when what is left runs nothing or can still hide the check's
 * exit code.
 */
export function alone(check: string): string | undefined {
  const rest = unpiped(check.trim());
  return runsNothing(rest) || hidesExitCode(rest) ? undefined : rest;
}

/**
 * Words that check nothing, and that a user may start a message to the agent with, such as "set it to
 * npm test": the web app takes the answer to OMH's question in its chat box. `sh` can exit 0 on each but
 * `yes`, which never ends.
 */
const IN_PASSING: ReadonlySet<string> = new Set([
  "break",
  "cancel",
  "continue",
  "exit",
  "help",
  "return",
  "set",
  "wait",
  "yes",
]);

/** Only a comment, assignments or redirections, such as `CI=1`, on which `sh` exits 0, or such a word. */
const runsNothing = (line: string) =>
  splitCommands(line).every((command) => {
    const [name] = wordsOf(command);
    // In any case, since a file system may ignore it: macOS has a `/usr/bin/wait`, and runs it as `Wait`.
    return name === undefined || IN_PASSING.has(name.toLowerCase());
  });

type Block =
  | { kind: "heading"; level: number; name: string }
  | { kind: "fence"; shell: boolean; lines: string[] }
  | { kind: "line"; text: string };

/** The commands of the section that holds the check, each once. */
function commandsIn(markdown: string): string[] {
  const blocks = blocksOf(markdown);
  const explicit = commandsUnder(EXPLICIT, blocks);
  return [...new Set(explicit.length > 0 ? explicit : commandsUnder(HEADINGS, blocks))];
}

/**
 * What the first section under a heading with one of these names gives, if it gives any. A section
 * runs to the next heading of the same level or higher, so a heading nested inside it adds to it.
 */
function commandsUnder(names: ReadonlySet<string>, blocks: readonly Block[]): string[] {
  for (const [at, block] of blocks.entries()) {
    if (block.kind !== "heading" || !names.has(block.name)) continue;
    const end = blocks.findIndex(
      (b, i) => i > at && b.kind === "heading" && b.level <= block.level
    );
    const section = blocks.slice(at + 1, end === -1 ? undefined : end);
    const inBlocks = section.flatMap((b) =>
      b.kind === "fence" && b.shell ? scriptOf(b.lines) : []
    );
    const commands = inBlocks.length > 0 ? inBlocks : inlineCommandsIn(section);
    if (commands.length > 0) return commands;
  }
  return [];
}

/**
 * The inline code that reads as a command, if the first one that is more than a comment does. If that
 * one doesn't, there is none: a later one is a worse guess, and some of those pass and prove nothing.
 */
function inlineCommandsIn(section: readonly Block[]): string[] {
  const codes = section
    .flatMap((block) => (block.kind === "line" ? [...block.text.matchAll(INLINE_CODE)] : []))
    // Nothing is left of a comment, such as Rust's `#[cfg(test)]`: run as the check, it would pass.
    .map(([, , code = ""]) => withoutComment(code.trim()))
    .filter((code) => code !== "");
  const [first = ""] = codes;
  return READS_AS_COMMAND.test(first) ? codes.filter((code) => READS_AS_COMMAND.test(code)) : [];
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

/** After a `\`, or an `&&`, the next line goes on with the command. */
const CONTINUES = /(?<!\\)\\$|&&$/;

/**
 * The block's commands, each on one line: blank lines and comments skipped, a `$ ` prompt cut. A
 * comment after a command is cut too, or the Conductor's run of the command alone would not match the
 * check.
 */
function scriptOf(lines: readonly string[]): string[] {
  const script: string[] = [];
  for (const line of lines) {
    const text = line.trim().replace(/^\$[ \t]+/, "");
    const last = script.at(-1);
    if (last !== undefined && CONTINUES.test(last)) {
      const start = last.replace(/\s*\\$/, "");
      // After an `&&`, a `> ` is the shell's own prompt. As a redirection it would run nothing and pass.
      const rest = start.endsWith("&&") ? text.replace(/^>[ \t]+/, "") : text;
      script[script.length - 1] = withoutComment(`${start} ${rest}`);
    } else if (text !== "" && !text.startsWith("#")) {
      script.push(withoutComment(text));
    }
  }
  return script;
}
