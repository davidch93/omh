// `bun run pack`: commits the package users install, for a release tag to name. OpenCode installs a
// git spec from the tagged tree as it stands. It builds nothing, and on 2.5.1 a manifest with
// `workspaces`, as this repo's has, or with a build or install script fails to install (#32). So the
// commit holds the built package and nothing else, and its parent is the source it was built from.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { run } from "@omh/core";
import manifest from "../package.json";

export const VERSION = manifest.version;

const ROOT = join(import.meta.dir, "..", "..", "..");

/** What users see. The workspace packages stay private, and npm holds the name `omh` back. */
const PUBLISHED = {
  name: "opencode-omh",
  version: VERSION,
  description: "Pushes from your OpenCode agent go out only with a passing check, or your yes.",
  repository: "github:davidch93/omh",
  license: "MIT",
  type: "module",
  exports: { ".": "./index.js", "./tui": "./tui.js" },
  engines: manifest.engines,
};

/**
 * Writes the package into `out`: a bundle for the server and one for the TUI, the manifest, and the
 * licences of OMH and its zod.
 */
export async function buildPackage(out: string): Promise<void> {
  const src = join(import.meta.dir, "..", "src");
  await bundle([join(src, "index.ts"), join(src, "tui.ts")], out);
  await Bun.write(join(out, "package.json"), `${JSON.stringify(PUBLISHED, null, 2)}\n`);
  await Bun.write(join(out, "LICENSE"), Bun.file(join(ROOT, "LICENSE")));
  const zod = dirname(Bun.resolveSync("zod/package.json", import.meta.dir));
  await Bun.write(join(out, "LICENSE.zod"), Bun.file(join(zod, "LICENSE")));
}

/** Bundles each entry of a plugin into `out`, as OpenCode can load it. */
export async function bundle(entrypoints: string[], out: string): Promise<void> {
  await Bun.build({
    entrypoints,
    outdir: out,
    target: "bun",
    // The host brings both. It refuses a plugin's own copy of the first, and a copy of the second would
    // draw nothing.
    external: ["@opencode/*", "@opentui/solid"],
  });
}

/**
 * Commits the package in the repo at `root`, on top of `HEAD`, and gives the commit's id. The commit
 * takes `HEAD`'s author and date, so `bun run pack` gives the same id for the same source on any
 * machine, and a release can be checked by packing it again. Run from another directory, the bundle
 * names its files by other paths, which gives another id. It moves no branch and touches neither the
 * index nor the work tree. Throws on uncommitted changes, which the commit's parent would not show.
 */
export async function commitPackage(root: string): Promise<string> {
  if ((await git(["status", "--porcelain"], { cwd: root })) !== "") {
    throw new Error("the work tree has uncommitted changes: commit them first");
  }
  const temp = await mkdtemp(join(tmpdir(), "omh-pack-"));
  try {
    const cwd = join(temp, "package");
    await mkdir(cwd);
    await buildPackage(cwd);
    const source = await git(["log", "-1", "--format=%an%n%ae%n%aI"], { cwd: root });
    const [name = "", email = "", date = ""] = source.split("\n");
    const env = {
      GIT_DIR: await git(["rev-parse", "--absolute-git-dir"], { cwd: root }),
      GIT_WORK_TREE: cwd,
      GIT_INDEX_FILE: join(temp, "index"),
      GIT_AUTHOR_NAME: name,
      GIT_AUTHOR_EMAIL: email,
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: name,
      GIT_COMMITTER_EMAIL: email,
      GIT_COMMITTER_DATE: date,
    };
    await git(["add", "--all", "--force", "."], { cwd, env });
    const tree = await git(["write-tree"], { cwd, env });
    const message = `chore(release): v${VERSION}, the built package`;
    return await git(["commit-tree", tree, "-p", "HEAD", "-m", message], { cwd, env });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function git(
  args: readonly string[],
  options: { cwd: string; env?: Record<string, string> }
): Promise<string> {
  const ran = await run(["git", ...args], { ...options, timeoutMs: 30_000 });
  if (ran.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${ran.stderr.trim()}`);
  return ran.stdout.trim();
}

if (import.meta.main) {
  try {
    const commit = await commitPackage(ROOT);
    console.log(`v${VERSION} is built in commit ${commit}, which nothing names yet. To tag it:

  git tag v${VERSION} ${commit}
  git push origin v${VERSION}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
