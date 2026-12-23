// Where an allowlisted agent's shell line leaves the project. The host's `read` asks its
// `external_directory` permission for a path outside, and its shell tool asks for no path a command
// names. So OMH asks for those, and the user's one rule holds both tools (#134).
import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type Asked, type Permission, refusalOf } from "./permission";
import { type LineRefusal, matches } from "./rules";
import { nameOf, type PlainCommand, type Word } from "./shell-line";

const EXTERNAL_DIRECTORY = "external_directory";

export interface Place {
  /** The folder the session runs in. */
  directory: string;
  /** The project's, which holds it: the top of the work tree. */
  root: string;
  /** The user's, for a `~`. */
  home: string;
}

export interface Line {
  commands: readonly PlainCommand[];
  /** The folder the call names for the line, as typed. */
  workdir?: string | undefined;
}

/** A way out of the project: the command and its word, and what `read` asks for the same path. */
export interface Exit {
  command: string;
  word: string;
  resource: string;
}

export type Reach =
  | { kind: "known"; exits: Exit[] }
  /** Only the shell can tell where `word` leads. */
  | { kind: "unknown"; command: string; word: string };

/** Why the line may not leave the project as it does, or `undefined` when it stays or may. */
export type RefuseExit = (
  asker: Pick<Asked, "sessionID" | "agent">,
  line: Line,
  signal: AbortSignal
) => Promise<LineRefusal | undefined>;

export function createExitCheck(permission: Permission, place: Place): RefuseExit {
  return async (asker, line, signal) => {
    const reach = await reachOf(line, place);
    if (reach.kind === "unknown") {
      return { message: unknownRefusal(reach.word), commands: [reach.command] };
    }
    const { exits } = reach;
    if (exits.length === 0) return undefined;
    const resources = distinct(exits.map(({ resource }) => resource));
    const asked = { ...asker, action: EXTERNAL_DIRECTORY, resources };
    if ((await refusalOf(permission, asked, signal)) === undefined) return undefined;
    const words = distinct(exits.map(({ word }) => word));
    return {
      message: exitRefusal(asker.agent, words),
      commands: distinct(exits.map(({ command }) => command)),
    };
  };
}

export const exitRefusal = (agent: string, words: readonly string[]) =>
  `OMH: the ${agent} agent may not leave the project for ${words.join(", ")}.`;

export const unknownRefusal = (word: string) =>
  `OMH: this agent's shell doesn't take \`${word}\`, since only the shell knows where it leads. ` +
  "Write the path out.";

/**
 * Where the line leaves the project. Every word counts, a pattern that is also a path too, since OMH
 * doesn't know each command's arguments. After a `cd` a word counts from each folder the line could
 * then be in, so `&&`, `||` and `|` need no reading.
 */
export async function reachOf({ commands, workdir }: Line, place: Place): Promise<Reach> {
  for (const command of commands) {
    const word = unknownIn(command);
    if (word !== undefined) return { kind: "unknown", command: nameOf(command), word };
  }
  const roots = [place.root, (await real(place.root)) ?? place.root];
  const exits: Exit[] = [];
  const look = async ({ command, word, path }: Named, from: string) => {
    const resource = await outside(from, path, roots);
    if (resource !== undefined) exits.push({ command, word, resource });
  };
  // As a `cd` before the line, but one that has surely run. The host reads a `~` there as home too.
  const start = workdir?.replace(/^~(?=\/|$)/, () => place.home);
  if (workdir !== undefined && start !== undefined) {
    await look({ command: "cd", word: workdir, path: start }, place.directory);
  }
  const folders = new Set([resolve(place.directory, start ?? ".")]);
  for (const named of commands.flatMap((command) => namedIn(command, place.home))) {
    for (const folder of [...folders]) {
      await look(named, folder);
      const target = resolve(folder, named.path);
      if (named.command === "cd" && (await real(target)) !== undefined) folders.add(target);
    }
  }
  return { kind: "known", exits };
}

/** A path that a command's word may name. */
interface Named {
  command: string;
  word: string;
  path: string;
}

const namedIn = (command: PlainCommand, home: string): Named[] =>
  command.words
    .slice(1)
    .flatMap((word) =>
      pathsOf(word, home).map((path) => ({ command: nameOf(command), word: word.text, path }))
    );

/** The first part of `command` that leads where only the shell can tell, or `undefined`. */
function unknownIn(command: PlainCommand): string | undefined {
  const args = command.words.slice(1);
  if (nameOf(command) === "cd" && !isOneFolder(args)) return command.read;
  return args.find(isUnknown)?.text;
}

/** Whether a `cd` names its folder. With two words zsh changes a part of the current one. */
const isOneFolder = ([word, ...others]: readonly Word[]) =>
  word !== undefined && others.length === 0 && word.glob < 0 && !/^[-+]/.test(word.text);

/** Another user's home, a folder of the shell's stack, or a way up from wherever a glob leads. */
const isUnknown = ({ text, glob, tilde }: Word) =>
  (tilde && !/^~(?:\/|$)/.test(text)) ||
  (glob >= 0 && text.slice(folderEnd(text, glob)).split("/").some(mayGoUp));

/** Whether a part of a path is `..`, or a glob that may be, as `.*` is in bash. Any `[` may. */
const mayGoUp = (part: string) =>
  part.startsWith(".") && (part.includes("[") || matches("..", part));

/** Where the folder that the glob at `glob` looks in ends. */
const folderEnd = (text: string, glob: number) => text.lastIndexOf("/", glob) + 1;

/**
 * The paths a word may name: up to its first glob, the folder that starts in, and of a flag, its value.
 * That follows a `=`, or the flag's letters, and any of those may be the value's own first one.
 */
function pathsOf({ text, glob, tilde }: Word, home: string): string[] {
  const start = glob < 0 ? text : text.slice(0, folderEnd(text, glob)) || ".";
  if (tilde) return [home + start.slice(1)];
  if (!start.startsWith("-")) return start === "" ? [] : [start];
  const letters = /^-[^-=/~.][^=/~.]*(?=[/~.])/.exec(start)?.[0].length ?? 0;
  if (letters > 0) {
    const values = Array.from({ length: letters - 1 }, (_, i) => start.slice(i + 2));
    // Of `-gsrc/`, what is left when every letter counts as a flag's.
    return values.filter((value) => value !== "/");
  }
  const value = start.indexOf("=") + 1;
  return value > 0 && value < start.length ? [start.slice(value)] : [];
}

/**
 * What `read` asks for `path`, or `undefined` when it names nothing, or `read` would not ask. That tool
 * goes by the path as typed, so it follows a link in the project out of it (host check).
 */
async function outside(
  from: string,
  path: string,
  roots: readonly string[]
): Promise<string | undefined> {
  if (path === "/dev/null") return undefined;
  // Not normalised: the kernel takes a `..` from where a link before it leads, not from the link.
  const at = await real(isAbsolute(path) ? path : `${from}/${path}`);
  if (at === undefined || isInside(at, roots)) return undefined;
  const typed = resolve(from, path);
  const byLink = isInside(typed, roots);
  // A `..` past a link leads where `read` never goes, since it drops the two.
  if (byLink && !/(?:^|\/)\.\.(?:\/|$)/.test(path)) return undefined;
  const named = byLink ? at : typed;
  const isFolder = await stat(at).then(
    (found) => found.isDirectory(),
    () => false
  );
  return join(isFolder ? named : dirname(named), "*");
}

/** The path with every link in it followed, or `undefined` when it names nothing that can be read. */
const real = (path: string) => realpath(path).catch(() => undefined);

/** Whether `path` is in one of `roots`: the project's folder as the host names it, or its real path. */
const isInside = (path: string, roots: readonly string[]) =>
  roots.some((root) => {
    const way = relative(root, path);
    return way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way);
  });

const distinct = (values: readonly string[]) => [...new Set(values)];
