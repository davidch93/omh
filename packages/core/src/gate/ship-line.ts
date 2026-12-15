// Finding the push or PR command in a shell line, and where it runs. The ship guard (#19) judges it.
import { resolve } from "node:path";
import { splitCommands, wordsOf } from "./commands";

/** The commands that ship, by their first words. `ship.patterns` adds more. */
const SHIPS = ["git push", "gh pr create", "glab mr create"] as const;
/** A `git push` with one of these sends no commit. */
const SENDS_NOTHING: ReadonlySet<string> = new Set(["--delete", "-d", "--dry-run", "-n"]);
/** git's own options, before its subcommand, whose value is the next word. */
const TAKES_VALUE: ReadonlySet<string> = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
]);
const MOVES_HEAD: ReadonlySet<string> = new Set([
  "commit",
  "merge",
  "rebase",
  "pull",
  "cherry-pick",
  "revert",
  "am",
  "reset",
  "checkout",
  "switch",
]);

export interface Ship {
  /** Where it runs. */
  dir: string;
  /** A command before it can move `HEAD`, so the commit it pushes may not exist yet. */
  movesHead: boolean;
}

/**
 * The push or PR command in `line`, the last when it has several, or `undefined`. It runs in `cwd`,
 * or where a `cd` before it or its own `git -C` leads.
 */
export function shipIn(
  line: string,
  cwd: string,
  patterns: readonly string[] = []
): Ship | undefined {
  const names = [...SHIPS, ...patterns].map(wordsOf).filter((words) => words.length > 0);
  let ship: Ship | undefined;
  let dir = cwd;
  let movesHead = false;
  /** Where each open subshell started: its `cd` ends with it. */
  const outer: string[] = [];
  for (const command of splitCommands(line)) {
    if (command.startsWith("(")) outer.push(dir);
    const { words, runsIn } = withoutGitOptions(wordsOf(command), dir);
    const [name, sub = ""] = words;
    if (isShip(words, names)) ship = { dir: runsIn, movesHead };
    if (name === "git" && MOVES_HEAD.has(sub)) movesHead = true;
    if (name === "cd") dir = resolve(dir, sub);
    if (endsSubshell(command)) dir = outer.pop() ?? dir;
  }
  return ship;
}

function isShip(words: readonly string[], names: readonly string[][]): boolean {
  const [name, sub, ...args] = words;
  if (name === "git" && sub === "push" && args.some((arg) => SENDS_NOTHING.has(arg))) return false;
  return names.some((named) => named.every((word, i) => words[i] === word));
}

/** It closes a `(` that an earlier command, or its own start, opened: `x=$(pwd)` closes its own. */
function endsSubshell(command: string): boolean {
  const inside = command.replace(/^\(/, "");
  return inside.split(")").length > inside.split("(").length;
}

/** `git -C repo -c x=y push` as `git push`, and where its `-C` takes it from `dir`. */
function withoutGitOptions(words: string[], dir: string): { words: string[]; runsIn: string } {
  if (words[0] !== "git") return { words, runsIn: dir };
  let [at, runsIn] = [1, dir];
  // A variable there holds options too: `git "${ID[@]}" commit`.
  for (let word = words[at]; word !== undefined && /^[-$]/.test(word); word = words[at]) {
    if (word === "-C") runsIn = resolve(runsIn, words[at + 1] ?? "");
    at += TAKES_VALUE.has(word) ? 2 : 1;
  }
  return { words: ["git", ...words.slice(at)], runsIn };
}
