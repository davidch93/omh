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

/** Only the shell can tell where `word` leads. */
interface Unknown {
  kind: "unknown";
  command: string;
  word: string;
}

export type Reach = { kind: "known"; exits: Exit[] } | Unknown;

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
  const unknown = commands.map(unknownIn).find((found) => found !== undefined);
  if (unknown) return unknown;
  const roots = [place.root, (await real(place.root)) ?? place.root];
  const exits: Exit[] = [];
  const look = async ({ command, word, path }: Named, folders: readonly string[]) => {
    for (const from of folders) {
      const resource = await outside(from, path, roots);
      if (resource !== undefined) exits.push({ command, word, resource });
    }
  };
  /** The folders that a `cd` enters from any of `from`, each looked at. */
  const enter = async (cd: Named, from: readonly string[]) => {
    const found = await Promise.all(from.map((folder) => entered(folder, cd.path)));
    const folders = distinct(found.filter((folder) => folder !== undefined));
    await look({ ...cd, path: "." }, folders);
    return folders;
  };
  let folders = [place.directory];
  if (workdir !== undefined) {
    // As a `cd` before the line, but one that has surely run. The host reads a `~` there as home too.
    const path = workdir.replace(/^~(?=\/|$)/, () => place.home);
    const found = await enter({ command: "cd", word: workdir, path }, folders);
    if (found.length > 0) folders = found;
  }
  for (const named of commands.flatMap((command) => namedIn(command, place.home))) {
    if (named.command === "cd") {
      const found = await enter(named, folders);
      if (found.length === 0 && isSearched(named.path)) return unknownFolder(`cd ${named.word}`);
      folders = distinct([...folders, ...found]);
    } else await look(named, folders);
  }
  return { kind: "known", exits };
}

/** Whether a `cd` also looks for `path` in the folders of the user's `CDPATH`, which OMH can't see. */
const isSearched = (path: string) => !/^\.{0,2}(?:\/|$)/.test(path);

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

/** The first part of `command` that leads where only the shell can tell. */
function unknownIn(command: PlainCommand): Unknown | undefined {
  const args = command.words.slice(1);
  if (nameOf(command) === "cd" && !isOneFolder(args)) return unknownFolder(command.read);
  const word = args.find(isUnknown)?.text;
  return word === undefined ? undefined : { kind: "unknown", command: nameOf(command), word };
}

const unknownFolder = (cd: string): Unknown => ({ kind: "unknown", command: "cd", word: cd });

/** Whether a `cd` names its folder. With two words zsh changes a part of the current one. */
const isOneFolder = ([word, ...others]: readonly Word[]) =>
  word !== undefined && others.length === 0 && word.glob < 0 && !/^[-+]/.test(word.text);

/**
 * Another user's home, a folder of the shell's stack, zsh's `=name` for a command's file, or a way up
 * from wherever a glob leads.
 */
const isUnknown = ({ text, glob, expands }: Word) =>
  (expands && !/^~(?:\/|$)/.test(text)) ||
  (glob >= 0 && text.slice(folderEnd(text, glob)).split("/").some(mayGoUp));

/** Whether a part of a path is `..`, or a glob that may be, as `.*` is in bash. Any `[` may. */
const mayGoUp = (part: string) =>
  part.startsWith(".") && (part.includes("[") || matches("..", part));

/** Where the folder that the glob at `glob` looks in ends. */
const folderEnd = (text: string, glob: number) => text.lastIndexOf("/", glob) + 1;

/**
 * The paths a word may name: up to its first glob, the folder that starts in, and of a flag, its value.
 * That follows a long flag's `=`, or a short one's letter. Any letter may be the last flag's, so what
 * follows each one counts.
 */
function pathsOf({ text, glob, expands }: Word, home: string): string[] {
  const start = glob < 0 ? text : text.slice(0, folderEnd(text, glob)) || ".";
  if (expands) return [home + start.slice(1)];
  if (!start.startsWith("-")) return start === "" ? [] : [start];
  const letters = /^-[^-/~.][^/~.]*(?=[/~.])/.exec(start)?.[0].length ?? 0;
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
  const at = await opened(from, path);
  if (at === undefined || isInside(at, roots)) return undefined;
  const typed = resolve(from, path);
  const byLink = isInside(typed, roots);
  // A `..` past a link leads where `read` never goes, since it drops the two.
  if (byLink && (await real(typed)) === at) return undefined;
  const named = byLink ? at : typed;
  return join((await isFolder(at)) ? named : dirname(named), "*");
}

/**
 * The folder a `cd` from `from` enters, or `undefined` for none. A shell drops a `..` with the part
 * before it, a link too, and tries the path as it is where that names no folder.
 */
async function entered(from: string, path: string): Promise<string | undefined> {
  const typed = resolve(from, path);
  if (await isFolder(typed)) return typed;
  const at = await opened(from, path);
  return at !== undefined && (await isFolder(at)) ? at : undefined;
}

/** What a program opens by `path`. The kernel takes a `..` from where a link before it leads. */
const opened = (from: string, path: string) => real(isAbsolute(path) ? path : `${from}/${path}`);

/** The path with every link in it followed, or `undefined` when it names nothing that can be read. */
const real = (path: string) => realpath(path).catch(() => undefined);

const isFolder = (path: string) =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false
  );

/** Whether `path` is in one of `roots`: the project's folder as the host names it, or its real path. */
const isInside = (path: string, roots: readonly string[]) =>
  roots.some((root) => {
    const way = relative(root, path);
    return way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way);
  });

const distinct = (values: readonly string[]) => [...new Set(values)];
