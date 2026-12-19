// Finding the push or PR command in a shell line, and where it runs. The ship guard (#19) judges it.
import { resolve } from "node:path";
import { endsInTail, splitCommands, subshellsOf, wordsOf } from "./commands";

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

/** A command that runs the one after it, past options of its own: `env -u A git push`. */
const RUNS_ANOTHER: ReadonlySet<string> = new Set([
  "env",
  "timeout",
  "command",
  "nohup",
  "nice",
  "exec",
  "sudo",
  "xargs",
]);

export interface Ship {
  /** Where it runs. */
  dir: string;
  /** A command before it can move `HEAD`, so the commit it pushes may not exist yet. */
  movesHead: boolean;
  /**
   * It is the line's last command but for a pipe into `tail`, the line's only one. `tail` hides its
   * exit code unless the line runs with `pipefail`.
   */
  intoTail: boolean;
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
  const commands = splitCommands(line);
  const tailed = endsInTail(line) ? commands.length - 2 : undefined;
  for (const [at, command] of commands.entries()) {
    const { opened, closed } = subshellsOf(command);
    outer.push(...Array<string>(opened).fill(dir));
    const { words, runsIn } = withoutGitOptions(behindAnother(wordsOf(command), names), dir);
    const [name, sub = ""] = words;
    if (isShip(words, names)) ship = { dir: runsIn, movesHead, intoTail: at === tailed };
    if (isMove(words)) movesHead = true;
    if (name === "cd") dir = resolve(dir, sub);
    if (closed > 0) dir = outer.splice(-closed)[0] ?? dir;
  }
  return ship;
}

/** Whether a command in `line` can move `HEAD`. */
export const movesHead = (line: string): boolean =>
  splitCommands(line).some((command) =>
    isMove(withoutGitOptions(behindAnother(wordsOf(command)), "").words)
  );

/**
 * What a command in `RUNS_ANOTHER` runs, if that is git or one of `names`. Its own options are not
 * read: too much taken for a push costs a check run, and too little lets one out.
 */
function behindAnother(words: string[], names: readonly string[][] = []): string[] {
  if (!RUNS_ANOTHER.has(words[0] ?? "")) return words;
  const runs = [["git"], ...names];
  const at = words.findIndex((_, i) =>
    runs.some((name) => name.every((w, j) => words[i + j] === w))
  );
  return at === -1 ? words : words.slice(at);
}

const isMove = ([name, sub = ""]: readonly string[]) => name === "git" && MOVES_HEAD.has(sub);

function isShip(words: readonly string[], names: readonly string[][]): boolean {
  const [name, sub, ...args] = words;
  if (name === "git" && sub === "push" && args.some((arg) => SENDS_NOTHING.has(arg))) return false;
  return names.some((named) => named.every((word, i) => words[i] === word));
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
