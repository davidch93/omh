// Finding the push or PR command in a shell line, where it runs and what it sends, and the reason that
// the Conductor put beside it. The ship guard (#19) judges it.
import { resolve } from "node:path";
import { commentsOf, endsInTail, splitCommands, subshellsOf, wordsOf } from "../shell-line";

/** The commands that ship, by their first words. `ship.patterns` adds more. */
const SHIPS = ["git push", "gh pr create", "glab mr create"] as const;
/** A `git push` with one of these sends no commit. */
const SENDS_NOTHING: ReadonlySet<string> = new Set(["--delete", "-d", "--dry-run", "-n"]);
/** The options of `git push` that send more than the line names. */
const SENDS_EVERY: readonly (readonly [option: string, Every])[] = [
  ["--all", "branch"],
  ["--branches", "branch"],
  ["--tags", "tag"],
  ["--mirror", "branch and tag"],
];
/** The options of `git push` whose value can be the next word. */
const PUSH_TAKES_VALUE: ReadonlySet<string> = new Set([
  "-o",
  "--push-option",
  "--repo",
  "--receive-pack",
  "--exec",
  "--recurse-submodules",
]);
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

/** A `$(…)` or backticks outside quotes, at whose spaces `wordsOf` splits. */
const OPENS_SUBSTITUTION = /\([^)]*$|^[^`]*`[^`]*$/;

type Every = "branch" | "tag" | "branch and tag";

/** A commit that a push sends, by the name git reads in `dir`, or more of them than it names. */
export type Sent = { kind: "ref"; ref: string; dir: string } | { kind: "every"; of: Every };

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
  /** What every push and PR command of the line sends, this one's and those before it (#98). */
  sends: Sent[];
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
  // A single word may be another command's argument: `cat ./deploy.sh` ships nothing.
  const behind = names.filter((words) => words.length > 1);
  let last: Omit<Ship, "sends"> | undefined;
  let dir = cwd;
  let movesHead = false;
  const sends: Sent[] = [];
  /** Where each open subshell started: its `cd` ends with it. */
  const outer: string[] = [];
  const commands = splitCommands(line);
  const tailed = endsInTail(line) ? commands.length - 2 : undefined;
  for (const [at, command] of commands.entries()) {
    const { opened, closed } = subshellsOf(command);
    outer.push(...Array<string>(opened).fill(dir));
    const words = wordsOf(command);
    const runs = runsOf(words, dir);
    const push = runs.find((run, i) => isShip(run.words, i === 0 ? names : behind));
    if (push) {
      sends.push(...sentBy(push));
      last = { dir: push.runsIn, movesHead, intoTail: at === tailed };
    }
    if (runs.some(isMove)) movesHead = true;
    if (words[0] === "cd") dir = resolve(dir, words[1] ?? "");
    if (closed > 0) dir = outer.splice(-closed)[0] ?? dir;
  }
  return last && { ...last, sends };
}

/** Whether a command in `line` can move `HEAD`. */
export const movesHead = (line: string): boolean =>
  splitCommands(line).some((command) => runsOf(wordsOf(command), "").some(isMove));

/**
 * Why the Conductor leaves what the Critic found, from `# leaves …` in `line`, as a refusal asks for it
 * (#213). For the user to read: nothing is judged by it.
 */
export function reasonIn(line: string): string | undefined {
  const reasons = commentsOf(line).flatMap(
    (comment) => /^#+\s*leaves\b[\s:]*(\S.*)/i.exec(comment)?.[1] ?? []
  );
  return reasons.length > 0 ? reasons.join("; ") : undefined;
}

interface Run {
  words: string[];
  runsIn: string;
}

/**
 * What a command may run: itself, and what starts at each later word, as in `env -u A git push`. Any
 * program can run another, so none is listed, and `echo git push` counts too.
 */
const runsOf = (words: string[], dir: string): Run[] =>
  words.map((_, i) => withoutGitOptions(words.slice(i), dir));

const isMove = ({ words: [name, sub = ""] }: Run) => name === "git" && MOVES_HEAD.has(sub);

function isShip(words: readonly string[], names: readonly string[][]): boolean {
  const [name, sub, ...args] = words;
  if (name === "git" && sub === "push" && args.some((arg) => SENDS_NOTHING.has(arg))) return false;
  return names.some((named) => named.every((word, i) => words[i] === word));
}

/**
 * A `git push` with no refspec sends `HEAD`, unless git's own config says more. One whose refspecs
 * only delete sends nothing. The words after an unquoted `$(…)` can't be told from its own, so it
 * stands for them all, as a name git can't read.
 */
function sentBy({ words, runsIn: dir }: Run): Sent[] {
  const [name, sub, ...args] = words;
  const named = (ref: string): Sent => ({ kind: "ref", ref, dir });
  if (name !== "git" || sub !== "push") return [named("HEAD")];
  const opens = args.findIndex((arg) => OPENS_SUBSTITUTION.test(arg));
  const read = opens === -1 ? args : args.slice(0, opens);
  const options = read.filter((arg) => arg.startsWith("-"));
  const [, ...refspecs] = read.filter(
    (arg, i) => !arg.startsWith("-") && !PUSH_TAKES_VALUE.has(read[i - 1] ?? "")
  );
  const sent = [...refspecs, ...options].flatMap((arg): Sent[] => {
    // `tag v1` is git's other way to write the tag `v1`. A branch of that name needs a `+` or a `:`.
    if (arg === "tag") return [];
    const word = arg.replace(/^\+/, "");
    const of = everyIn(word);
    if (of !== undefined) return [{ kind: "every", of }];
    const [source = ""] = word.split(":");
    return /^(?:[-^]|$)/.test(source) ? [] : [named(source)];
  });
  if (opens !== -1) sent.push(named("$(…)"));
  return refspecs.length === 0 && sent.length === 0 ? [named("HEAD")] : sent;
}

/** `:` sends each branch that both sides have. git takes an option by its start too, as in `--tag`. */
function everyIn(word: string): Every | undefined {
  if (word === ":") return "branch";
  return SENDS_EVERY.find(([option]) => word.length > 2 && option.startsWith(word))?.[1];
}

/** `git -C repo -c x=y push` as `git push`, and where its `-C` takes it from `dir`. */
function withoutGitOptions(words: string[], dir: string): Run {
  if (words[0] !== "git") return { words, runsIn: dir };
  let [at, runsIn] = [1, dir];
  // A variable there holds options too: `git "${ID[@]}" commit`.
  for (let word = words[at]; word !== undefined && /^[-$]/.test(word); word = words[at]) {
    if (word === "-C") runsIn = resolve(runsIn, words[at + 1] ?? "");
    at += TAKES_VALUE.has(word) ? 2 : 1;
  }
  return { words: ["git", ...words.slice(at)], runsIn };
}
