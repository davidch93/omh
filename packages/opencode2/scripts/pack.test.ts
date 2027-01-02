import { expect, test } from "bun:test";
import { isBuiltin } from "node:module";
import { join } from "node:path";
import { type GitRepo, gitRepo, tempDir } from "@omh/core/testing";
import type { Plugin } from "@opencode/plugin";
import { createStub } from "../src/testing";
import { SUPPORTED_HOSTS } from "../src/version";
import { buildPackage, commitPackage, VERSION } from "./pack";

const ROOT = join(import.meta.dir, "..", "..", "..");

test("the package installs with nothing to build or fetch", async () => {
  await using out = await tempDir();
  await buildPackage(out.path);

  const manifest = await Bun.file(join(out.path, "package.json")).json();
  expect(manifest).toMatchObject({
    name: "opencode-omh",
    version: VERSION,
    license: "MIT",
    exports: { ".": "./index.js", "./tui": "./tui.js" },
    engines: { opencode: SUPPORTED_HOSTS },
  });
  // With workspaces or a build script, OpenCode 2.5.1 runs itself as npm, and the install fails.
  for (const key of ["scripts", "workspaces", "dependencies", "private"]) {
    expect(manifest).not.toHaveProperty(key);
  }
  const imported = async (entry: string) => {
    const code = await Bun.file(join(out.path, entry)).text();
    const imports = new Bun.Transpiler({ loader: "js" }).scanImports(code);
    return imports.map(({ path }) => path).filter((path) => !isBuiltin(path));
  };
  expect(await imported("index.js")).toEqual([]);
  // OpenCode's TUI brings this one. With a copy of its own in the bundle, OMH would draw nothing.
  expect(await imported("tui.js")).toEqual(["@opentui/solid"]);
});

test("the bundle is the plugin: it starts OMH and stops it", async () => {
  await using out = await tempDir();
  await using repo = await gitRepo();
  await buildPackage(out.path);
  const { default: plugin }: { default: Plugin.Plugin } = await import(join(out.path, "index.js"));
  const stub = createStub({ directory: repo.path });

  const stop = await plugin.setup(stub.context);

  expect(plugin.id).toBe("omh");
  expect(stub.live()).not.toEqual({});
  await stop?.();
  expect(stub.live()).toEqual({});
});

test("the commit holds the package alone, on top of HEAD, and moves nothing", async () => {
  await using repo = await gitRepo();
  await commitSource(repo);
  const head = await repo.git("rev-parse", "HEAD");

  const commit = await commitPackage(repo.path);

  const files = await repo.git("ls-tree", "-r", "--name-only", commit);
  expect(files.trim().split("\n")).toEqual([
    "LICENSE",
    "LICENSE.zod",
    "index.js",
    "package.json",
    "tui.js",
  ]);
  expect(await repo.git("rev-parse", `${commit}^`)).toBe(head);
  expect(await repo.git("rev-parse", "HEAD")).toBe(head);
  expect(await repo.git("status", "--porcelain")).toBe("");
});

test("the commit's author and dates are its source's, so any machine makes the same one", async () => {
  await using repo = await gitRepo();
  await commitSource(repo);

  const commit = await commitPackage(repo.path);

  const people = await repo.git("log", "-1", "--format=%an <%ae> %aI%n%cn <%ce> %cI", commit);
  const source = "OMH <omh@example.com> 2026-01-02T03:04:05+07:00";
  expect(people.trim().split("\n")).toEqual([source, source]);
});

test("uncommitted changes are refused, since the commit's parent would not show them", async () => {
  await using repo = await gitRepo();
  await Bun.write(join(repo.path, "source.ts"), "export {};\n");

  await expect(commitPackage(repo.path)).rejects.toThrow("uncommitted changes");
});

test("bun.lock names this version, or the next `bun install` would edit it and `pack` refuse", async () => {
  const lock = Bun.JSONC.parse(await read("bun.lock")) as {
    workspaces: Record<string, { version?: string }>;
  };

  expect(lock.workspaces["packages/opencode2"]?.version).toBe(VERSION);
});

test("the docs install `stable`, which each release moves, and the changelog says what is in this one", async () => {
  const pages = await Promise.all(["README.md", "docs/reference/configuration.md"].map(read));

  for (const page of pages) {
    const specs = page.match(/github:davidch93\/omh#[^\s"`]+/g) ?? [];
    expect(new Set(specs)).toEqual(new Set(["github:davidch93/omh#stable"]));
  }
  expect((await read("CHANGELOG.md")).split("\n")).toContain(`## ${VERSION}`);
});

const read = (path: string) => Bun.file(join(ROOT, path)).text();

async function commitSource(repo: GitRepo): Promise<void> {
  await Bun.write(join(repo.path, "source.ts"), "export {};\n");
  await repo.git("add", "-A");
  await repo.git("commit", "-q", "-m", "source", "--date=2026-01-02T03:04:05+07:00");
}
