// What OMH reads of git: the tree of the work tree and of a commit, diffs, and what a remote already
// has. It never writes the user's index.
import { copyFile, mkdtemp, realpath, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isMissing, messageOf } from "./errors";
import { type RunResult, run } from "./proc";

/**
 * git answers in milliseconds, but a tree hash over a stale stat cache reads every file, which takes
 * seconds on a large repo. The bound only stops a hung git.
 */
const TIMEOUT_MS = 60_000;

/**
 * Unset for every call. First, what `git rev-parse --local-env-vars` lists, as `git submodule`
 * does: OpenCode may inherit them, from a git hook for one, and each points git at another repo,
 * index or config file. An inherited `GIT_INDEX_FILE` would change the answer of `--git-path index`.
 * Like git, it keeps `GIT_CONFIG_PARAMETERS` and `GIT_CONFIG_COUNT`: they carry the user's
 * settings, such as the `safe.directory` that lets git read a repo mounted into a container. Then
 * three that change a diff: `GIT_DIFF_OPTS` sets its lines of context, and a global glob or
 * case-insensitive pathspec setting makes git refuse `--literal-pathspecs`.
 */
const CLEARED_ENV: Record<string, undefined> = Object.fromEntries(
  [
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_CONFIG",
    "GIT_OBJECT_DIRECTORY",
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_IMPLICIT_WORK_TREE",
    "GIT_GRAFT_FILE",
    "GIT_INDEX_FILE",
    "GIT_NO_REPLACE_OBJECTS",
    "GIT_REPLACE_REF_BASE",
    "GIT_PREFIX",
    "GIT_SHALLOW_FILE",
    "GIT_COMMON_DIR",
    "GIT_DIFF_OPTS",
    "GIT_GLOB_PATHSPECS",
    "GIT_ICASE_PATHSPECS",
  ].map((name) => [name, undefined])
);

/**
 * For `add` and `write-tree` on the index copy. With a split index, git would write a shared index
 * for the copy into the real git dir. A file-system monitor's daemon, which git starts when none
 * runs, dies with `run`'s process group, so every hash would wait 1–2 s for a new one.
 */
const COPY_CONFIG = ["-c", "core.splitIndex=false", "-c", "core.fsmonitor=false"];

/** A raw diff's status letter. `M`, and `T` for a file that became a link, read as modified. */
const STATUS: Readonly<Record<string, FileStatus>> = { A: "added", D: "deleted" };

/** git failed, timed out or could not start. `reason` is its stderr, in the user's locale. */
export interface GitFailed {
  kind: "failed";
  reason: string;
}

/** The output passed `run`'s cap and lost its start, so it was not parsed. */
export interface TooLarge {
  kind: "too-large";
}

export type FileStatus = "added" | "modified" | "deleted" | "renamed";

export interface FileStat {
  path: string;
  /** The path before a rename. */
  from?: string;
  status: FileStatus;
  /** 0 for a binary file. */
  added: number;
  deleted: number;
}

/** Both paths of a renamed file. */
export const pathsOf = ({ from, path }: FileStat): string[] =>
  from === undefined ? [path] : [from, path];

export interface DiffStat {
  files: FileStat[];
  totalAdded: number;
  totalDeleted: number;
}

export interface ReadOptions {
  /** Aborting kills git, and the read fails. */
  signal?: AbortSignal | undefined;
}

export interface DiffOptions extends ReadOptions {
  /**
   * Only these files, each matched as written. An empty list gives an empty diff. A renamed file
   * needs both its paths, or it shows as added in full.
   */
  paths?: readonly string[];
}

/** `files`, with their lines added up. */
export const statOf = (files: FileStat[]): DiffStat => ({
  files,
  totalAdded: files.reduce((sum, file) => sum + file.added, 0),
  totalDeleted: files.reduce((sum, file) => sum + file.deleted, 0),
});

/**
 * The tree a commit of the whole work tree would record: untracked files in, ignored files out. It
 * adds to a copy of the real index, so the real one is never written or locked, and the copy's stat
 * cache spares reading the files that did not change.
 */
export async function treeHash(
  cwd: string,
  { signal }: ReadOptions = {}
): Promise<{ kind: "ok"; tree: string } | GitFailed> {
  // No `--path-format=absolute`: a git before 2.31 echoes it back and exits 0.
  const located = await git(cwd, ["rev-parse", "--git-path", "index"], { signal });
  if (located.exitCode !== 0) return failed(located);
  let dir: string | undefined;
  try {
    // A directory, not a file name: git refuses an empty index file, and reads a missing one as empty.
    dir = await mkdtemp(join(tmpdir(), "omh-index-"));
    const index = join(dir, "index");
    // Relative to `cwd` in the main worktree, absolute in a linked one.
    await copyIndex(resolve(cwd, located.stdout.trim()), index);
    const extra = { env: { GIT_INDEX_FILE: index }, signal };
    const add = await git(cwd, [...COPY_CONFIG, "add", "--all"], extra);
    if (add.exitCode !== 0) return failed(add);
    const tree = await git(cwd, [...COPY_CONFIG, "write-tree"], extra);
    return tree.exitCode === 0 ? { kind: "ok", tree: tree.stdout.trim() } : failed(tree);
  } catch (failure) {
    return { kind: "failed", reason: messageOf(failure) };
  } finally {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
}

/** The tree that a read gave, or `undefined` when there is none or git failed. */
export const treeIn = (
  read: { kind: "ok"; tree: string } | { kind: "no-head" } | GitFailed
): string | undefined => (read.kind === "ok" ? read.tree : undefined);

/** The tree of the commit `HEAD` names, which is what a push sends. */
export async function headTree(
  cwd: string,
  { signal }: ReadOptions = {}
): Promise<{ kind: "ok"; tree: string } | { kind: "no-head" } | GitFailed> {
  const head = await git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{tree}"], { signal });
  // Before the first commit it exits 1 and says nothing. Outside a repo it exits 128.
  if (head.exitCode === 1) return { kind: "no-head" };
  return head.exitCode === 0 ? { kind: "ok", tree: head.stdout.trim() } : failed(head);
}

/** The tree of `commit`, a ref or a hash. */
export async function commitTree(
  cwd: string,
  commit: string,
  { signal }: ReadOptions = {}
): Promise<{ kind: "ok"; tree: string } | GitFailed> {
  const args = ["rev-parse", "--verify", "--end-of-options", `${commit}^{tree}`];
  const found = await git(cwd, args, { signal });
  return found.exitCode === 0 ? { kind: "ok", tree: found.stdout.trim() } : failed(found);
}

/**
 * The trees of the commits behind `HEAD` that a remote already has and that a push of it builds on,
 * going by the repo's remote-tracking refs. There are `others` only after a merge of two published
 * branches, such as the main branch into one whose PR is open. The empty tree when no remote has any
 * of it.
 */
export async function publishedTrees(
  cwd: string,
  { signal }: ReadOptions = {}
): Promise<{ kind: "ok"; tree: string; others: string[] } | GitFailed> {
  // The commits no remote has, then each published one they build on, marked `-`.
  const args = ["rev-list", "--boundary", "HEAD", "--not", "--remotes"];
  const listed = await git(cwd, args, { signal });
  if (listed.exitCode !== 0) return failed(listed);
  const commits = linesOf(listed.stdout);
  let bases = ["HEAD"];
  if (commits.length > 0) {
    const published = commits.filter((line) => line.startsWith("-")).map((line) => line.slice(1));
    if (published.length === 0) {
      const empty = await git(cwd, ["hash-object", "-t", "tree", "/dev/null"], { signal });
      if (empty.exitCode !== 0) return failed(empty);
      return { kind: "ok", tree: empty.stdout.trim(), others: [] };
    }
    // Without any that another of them holds.
    const newest = await git(cwd, ["merge-base", "--all", "HEAD", ...published], { signal });
    if (newest.exitCode !== 0) return failed(newest);
    bases = linesOf(newest.stdout);
  }
  const trees = bases.map((commit) => `${commit}^{tree}`);
  const found = await git(cwd, ["rev-parse", ...trees], { signal });
  if (found.exitCode !== 0) return failed(found);
  const [tree = "", ...others] = linesOf(found.stdout);
  return { kind: "ok", tree, others };
}

/**
 * Whether a remote already has the commit `HEAD` names, going by the repo's remote-tracking refs. No
 * when git can't tell.
 */
export async function onRemote(cwd: string, { signal }: ReadOptions = {}): Promise<boolean> {
  // Without the `--`, git refuses `HEAD` as ambiguous beside a file of that name.
  const args = ["rev-list", "--max-count=1", "HEAD", "--not", "--remotes", "--"];
  const missing = await git(cwd, args, { signal });
  return missing.exitCode === 0 && missing.stdout === "";
}

/** The root of the work tree holding `cwd`, resolved through links. */
export async function topLevel(
  cwd: string,
  { signal }: ReadOptions = {}
): Promise<{ kind: "ok"; dir: string } | GitFailed> {
  return pathFrom(cwd, await git(cwd, ["rev-parse", "--show-toplevel"], { signal }));
}

/** The git directory every worktree of the repo shares, resolved through links. */
export async function commonDir(
  cwd: string,
  { signal }: ReadOptions = {}
): Promise<{ kind: "ok"; dir: string } | GitFailed> {
  return pathFrom(cwd, await git(cwd, ["rev-parse", "--git-common-dir"], { signal }));
}

/** The files that differ from `from` to `to`, each a ref or a tree hash, renames included. */
export async function diffStat(
  cwd: string,
  from: string,
  to: string,
  { signal }: ReadOptions = {}
): Promise<{ kind: "ok"; stat: DiffStat } | GitFailed | TooLarge> {
  const args = ["diff-tree", "-r", "-M", "-z", "--raw", "--numstat", from, to];
  const result = await git(cwd, args, { signal });
  if (result.exitCode !== 0) return failed(result);
  if (result.truncated) return { kind: "too-large" };
  return { kind: "ok", stat: parseStat(result.stdout) };
}

/** The paths that differ from `from` to `to`, a renamed file's both. `undefined` when git can't tell. */
export async function changedPaths(
  cwd: string,
  from: string,
  to: string,
  options: ReadOptions = {}
): Promise<string[] | undefined> {
  const read = await diffStat(cwd, from, to, options);
  return read.kind === "ok" ? read.stat.files.flatMap(pathsOf) : undefined;
}

/**
 * The unified diff from `from` to `to`. `diff-tree` is plumbing, so the user's color, prefix,
 * external diff and textconv settings never change its format.
 */
export async function diff(
  cwd: string,
  from: string,
  to: string,
  { paths, signal }: DiffOptions = {}
): Promise<{ kind: "ok"; text: string } | GitFailed | TooLarge> {
  if (paths?.length === 0) return { kind: "ok", text: "" };
  // Non-ASCII paths stay readable, and `app/[id].ts` names that file, not a pattern.
  const flags = ["-c", "core.quotePath=false", "--literal-pathspecs"];
  const args = [...flags, "diff-tree", "-r", "-p", "-M", from, to];
  if (paths !== undefined) args.push("--", ...paths);
  const result = await git(cwd, args, { signal });
  if (result.exitCode !== 0) return failed(result);
  if (result.truncated) return { kind: "too-large" };
  return { kind: "ok", text: result.stdout };
}

/**
 * Copies the real index with its mtime, in whole seconds. git trusts an entry's cached stat only
 * when the entry is older than the index file, so a copy stamped now would trust a same-size edit
 * made in the second the real index was written, and hash the old content. Read before the copy,
 * the mtime is never later than the copy's content, and an earlier one only makes git re-read a
 * few more files. Only a repo with no index yet, a fresh `git init`, starts empty: an empty index
 * also leaves out a tracked file that matches `.gitignore`, so its tree would differ from the commit's.
 */
async function copyIndex(from: string, to: string): Promise<void> {
  let seconds: number;
  try {
    seconds = Math.floor((await stat(from)).mtimeMs / 1000);
  } catch (failure) {
    if (isMissing(failure)) return;
    throw failure;
  }
  await copyFile(from, to);
  await utimes(to, seconds, seconds);
}

function git(
  cwd: string,
  args: readonly string[],
  extra: { env?: Record<string, string> } & ReadOptions = {}
): Promise<RunResult> {
  const env = { ...CLEARED_ENV, ...extra.env };
  return run(["git", ...args], { cwd, timeoutMs: TIMEOUT_MS, ...extra, env });
}

function failed(result: RunResult): GitFailed {
  if (result.timedOut) return { kind: "failed", reason: `git timed out after ${TIMEOUT_MS} ms` };
  const exit = result.exitCode === null ? "git was stopped" : `git exited ${result.exitCode}`;
  return { kind: "failed", reason: result.stderr.trim() || exit };
}

/** The path git printed, made absolute against `cwd` and resolved through links. */
async function pathFrom(
  cwd: string,
  result: RunResult
): Promise<{ kind: "ok"; dir: string } | GitFailed> {
  if (result.exitCode !== 0) return failed(result);
  try {
    return { kind: "ok", dir: await realpath(resolve(cwd, result.stdout.trim())) };
  } catch (failure) {
    return { kind: "failed", reason: messageOf(failure) };
  }
}

/**
 * Reads `--raw --numstat -z`: every raw entry, then every numstat entry, in the same order. A
 * rename names both paths in each, and its numstat entry leaves the usual path field empty.
 * No copies appear: `diff-tree` looks for them only when asked.
 */
function parseStat(out: string): DiffStat {
  const fields = out.split("\0");
  const entries: Omit<FileStat, "added" | "deleted">[] = [];
  let at = 0;
  for (let meta = fields[at]; meta?.startsWith(":"); meta = fields[at]) {
    const letter = meta.charAt(meta.lastIndexOf(" ") + 1);
    if (letter === "R") {
      entries.push({ path: fields[at + 2] ?? "", from: fields[at + 1] ?? "", status: "renamed" });
      at += 3;
    } else {
      entries.push({ path: fields[at + 1] ?? "", status: STATUS[letter] ?? "modified" });
      at += 2;
    }
  }
  const files = entries.map((entry): FileStat => {
    // A binary file counts `-` for both.
    const [, added = "-", deleted = "-"] = /^(\d+|-)\t(\d+|-)\t/.exec(fields[at] ?? "") ?? [];
    at += entry.from === undefined ? 1 : 3;
    return { ...entry, added: Number(added) || 0, deleted: Number(deleted) || 0 };
  });
  return statOf(files);
}

const linesOf = (out: string) => out.split("\n").filter((line) => line !== "");
