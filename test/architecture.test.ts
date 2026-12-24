import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { dirname } from "node:path/posix";
import { CAST } from "../packages/assets/src/cast";
import { checkArchitecture, type Manifest, type Rule } from "./architecture";
import type { SourceFile } from "./source-facts";

const ROOT = join(import.meta.dir, "..");

interface PackageJson {
  name: string;
  exports?: string | Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

async function readRepo(): Promise<{ files: SourceFile[]; manifests: Manifest[] }> {
  const files: SourceFile[] = [];
  for await (const path of new Bun.Glob("packages/*/src/**/*.ts").scan({ cwd: ROOT })) {
    files.push({ path, source: await Bun.file(join(ROOT, path)).text() });
  }
  const manifests: Manifest[] = [];
  for await (const path of new Bun.Glob("packages/*/package.json").scan({ cwd: ROOT })) {
    const json = (await Bun.file(join(ROOT, path)).json()) as PackageJson;
    const declared = [json.dependencies, json.devDependencies, json.peerDependencies];
    manifests.push({
      dir: dirname(path),
      name: json.name,
      dependencies: declared.flatMap((deps) => Object.keys(deps ?? {})),
      exports: typeof json.exports === "string" ? { ".": json.exports } : (json.exports ?? {}),
    });
  }
  return { files, manifests };
}

test("the repo keeps its architecture", async () => {
  const { files, manifests } = await readRepo();
  const violations = checkArchitecture(files, manifests);

  expect(files.length).toBeGreaterThan(0);
  expect(violations.map((v) => `${v.at} [${v.rule}] ${v.message}`)).toEqual([]);
});

test("only the cast spells a character's name, in any case: no prompt, other source or file name does", async () => {
  const words = Object.values(CAST).flatMap(({ character }) => character.toLowerCase().split(" "));
  const spelled: string[] = [];
  for await (const path of new Bun.Glob("packages/*/{src,prompts}/**/*.{ts,md}").scan(ROOT)) {
    if (path.endsWith(".test.ts")) continue;
    const text = `${path}\n${await Bun.file(join(ROOT, path)).text()}`.toLowerCase();
    if (words.some((word) => text.includes(word))) spelled.push(path);
  }

  expect(spelled).toEqual(["packages/assets/src/cast.ts"]);
});

test("the isolated install refuses a workspace package its importer does not declare", () => {
  const src = (pkg: string) => join(ROOT, "packages", pkg, "src");

  expect(Bun.resolveSync("@omh/assets", src("core"))).toEndWith(join("assets", "src", "index.ts"));
  expect(() => Bun.resolveSync("@omh/core", src("assets"))).toThrow();
});

describe("the checker", () => {
  const MANIFESTS: Manifest[] = [
    {
      dir: "packages/assets",
      name: "@omh/assets",
      dependencies: [],
      exports: { ".": "./src/index.ts" },
    },
    {
      dir: "packages/core",
      name: "@omh/core",
      dependencies: ["@omh/assets", "zod"],
      exports: { ".": "./src/index.ts", "./testing": "./src/testing.ts" },
    },
    {
      dir: "packages/opencode2",
      name: "@omh/opencode2",
      dependencies: ["@omh/core", "@opencode/plugin"],
      exports: { ".": "./src/index.ts" },
    },
  ];

  // A repo that breaks no rule, while touching the edge of each: type positions and property names
  // in the kernel, tests importing test code and writing files, and the owners that may spawn, read
  // env and make a file.
  const CLEAN: Record<string, string> = {
    "packages/assets/src/index.ts": `import critic from "../prompts/critic.md" with { type: "text" };
      export const PROMPTS = { critic };`,
    "packages/core/src/config.ts": `import { z } from "zod";
      export const Options = z.object({ timeout: z.number() });
      export const read = (o: { Date: number }) => o.Date;
      export class OptionsError extends Error {}`,
    "packages/core/src/graph/step.ts": `import type { Options } from "../config";
      export const step = (o: Options, t: ReturnType<typeof setTimeout>) => [o, t];`,
    "packages/core/src/graph/step.test.ts": `import { fake } from "../testing";
      export const at = Date.now();`,
    "packages/core/src/host/types.ts": `export type Call = { kind: "shell" };`,
    "packages/core/src/host/port.ts": `import { z } from "zod";
      import type { Call } from "./types";`,
    "packages/core/src/host/fake.ts": `import type { Call } from "./types";`,
    "packages/core/src/files.ts": `import { mkdir, open } from "node:fs/promises";`,
    "packages/core/src/git.ts": `import { copyFile, mkdtemp } from "node:fs/promises";`,
    "packages/core/src/git.test.ts": `import { writeFile } from "node:fs/promises";`,
    "packages/core/src/proc.ts": `export const run = () => Bun.spawn(["true"], { env: process.env });`,
    "packages/core/src/runtime/module.ts": "export interface OmhModule { name: string }",
    "packages/core/src/runtime/store.ts": "export const save = () => undefined;",
    "packages/core/src/runtime/runner.ts": `import { save } from "./store";
      import { step } from "../graph/step";
      import { run } from "../proc";`,
    "packages/core/src/gate/check.ts": `import { PROMPTS } from "@omh/assets";
      import { run } from "../proc";
      import type { OmhModule } from "../runtime/module";`,
    "packages/core/src/review/triage.ts": `import { check } from "../gate/check";`,
    "packages/core/src/plugin.ts": `import { triage } from "./review/triage";`,
    "packages/core/src/index.ts": `export { start } from "./plugin";`,
    "packages/core/src/testing.ts": `export * from "./host/fake";`,
    "packages/opencode2/src/index.ts": `import type { Plugin } from "@opencode/plugin";
      import { start } from "@omh/core";
      const debug = process.env.OMH_DEBUG;`,
    "packages/opencode2/src/index.test.ts": `import { fake } from "@omh/core/testing";`,
  };

  const repoWith = (planted: Record<string, string> = {}): SourceFile[] =>
    Object.entries({ ...CLEAN, ...planted }).map(([path, source]) => ({ path, source }));

  test("passes a repo that breaks no rule", () => {
    expect(checkArchitecture(repoWith(), MANIFESTS)).toEqual([]);
  });

  test("refuses a package that is not placed", () => {
    const extra = { dir: "packages/extra", name: "@omh/extra", dependencies: [], exports: {} };

    expect(checkArchitecture(repoWith(), [...MANIFESTS, extra])).toMatchObject([
      { rule: "dependencies", at: "packages/extra/package.json" },
    ]);
  });

  const core = (file: string) => `packages/core/src/${file}`;
  const FEATURE = core("ship/guard.ts");
  const KERNEL = core("graph/edges.ts");
  const ADAPTER = "packages/opencode2/src/host.ts";

  // Each row plants one file, as [what it does, path, source], into the clean repo.
  const PLANTED: Record<Rule, [string, string, string][]> = {
    dependencies: [
      ["core imports the adapter", FEATURE, `import { x } from "@omh/opencode2";`],
      ["core imports the adapter's types", FEATURE, `import type { X } from "@omh/opencode2";`],
      ["core re-exports the adapter", FEATURE, `export { x } from "@omh/opencode2";`],
      ["core imports the adapter lazily", FEATURE, `await import("@omh/opencode2");`],
      ["core names the adapter in a type", FEATURE, `type X = import("@omh/opencode2").X;`],
      ["core imports OpenCode", FEATURE, `import type { P } from "@opencode/plugin";`],
      ["assets imports core", "packages/assets/src/cast.ts", `import "@omh/core";`],
      ["core imports a root dev tool", FEATURE, `import ts from "typescript";`],
    ],
    entries: [
      ["the adapter reaches inside core", ADAPTER, `import "@omh/core/src/proc";`],
      ["the adapter climbs into core", ADAPTER, `import "../../core/src/proc";`],
      ["production code imports the test entry", ADAPTER, `import "@omh/core/testing";`],
      ["a feature imports the fake host", FEATURE, `import { fake } from "../host/fake";`],
      ["the plugin imports a shared test helper", core("plugin.ts"), `import "./testing/quest";`],
      [
        "the adapter climbs through node_modules",
        ADAPTER,
        `import "../node_modules/@omh/core/src/x";`,
      ],
    ],
    layers: [
      ["a core file sits in no layer", core("stray.ts"), "export {};"],
      ["infrastructure imports a feature", core("git.ts"), `import "./gate/check";`],
      ["infrastructure imports by a .js name", core("git.ts"), `import "./plugin.js";`],
      ["infrastructure imports core by name", core("git.ts"), `import { start } from "@omh/core";`],
      ["features import in a cycle", core("gate/check.ts"), `import "../review/triage";`],
      ["the kernel imports infrastructure", KERNEL, `import "../proc";`],
      ["the kernel imports node", KERNEL, `import "node:fs";`],
      ["the kernel reads the clock", KERNEL, "Date.now();"],
      ["the kernel rolls dice", KERNEL, "Math.random();"],
      ["the kernel reaches globalThis", core("config.ts"), "globalThis.crypto;"],
      ["the kernel reaches global", KERNEL, "global.Date.now();"],
      ["the kernel extends Date", KERNEL, "export class Clock extends Date {}"],
      ["the kernel aliases Math", KERNEL, "const M = Math; M.random();"],
      ["the kernel packs crypto into an object", KERNEL, "export const io = { crypto };"],
      ["host/ imports the kernel", core("host/port.ts"), `import "../config";`],
    ],
    owners: [
      ["a feature imports the store", FEATURE, `import { save } from "../runtime/store";`],
      [
        "the plugin imports the store",
        core("plugin.ts"),
        `import { save } from "./runtime/store";`,
      ],
      ["a feature imports the runner", FEATURE, `import { run } from "../runtime/runner";`],
      [
        "a feature imports the runner's types",
        FEATURE,
        `import type { R } from "../runtime/runner";`,
      ],
      ["a feature imports spawn from bun", FEATURE, `import { spawn } from "bun";`],
      ["a feature calls Bun.spawn", FEATURE, `Bun.spawn(["git"]);`],
      ["a feature calls Bun.$ by an alias", FEATURE, `import * as B from "bun"; B.$;`],
      ["a feature reaches Bun through globalThis", FEATURE, "globalThis.Bun.spawn([]);"],
      ["a feature aliases Bun", FEATURE, "const B = Bun; B.spawn([]);"],
      ["a feature imports bun lazily", FEATURE, `const { spawn } = await import("bun");`],
      [
        "a feature imports child_process",
        FEATURE,
        `import { execFile } from "node:child_process";`,
      ],
      ["a feature requires child_process", FEATURE, `import cp = require("node:child_process");`],
      ["a feature reads process.env", FEATURE, "process.env.HOME;"],
      ["a feature casts process", FEATURE, "(process as any).env;"],
      ["a feature requires node:process", FEATURE, `require("node:process").env;`],
      ["a feature reads Bun.env", FEATURE, `Bun["env"].HOME;`],
      ["a feature reads import.meta.env", FEATURE, "import.meta.env.HOME;"],
      ["a feature unpacks env", FEATURE, "const { env } = process;"],
      ["a feature imports env", FEATURE, `import { env } from "node:process";`],
      ["a test reads the environment", core("gate/check.test.ts"), "process.env.HOME;"],
      ["a feature makes a directory", FEATURE, `import { mkdir } from "node:fs/promises";`],
      ["a feature writes by an alias", FEATURE, `import * as f from "node:fs"; f.writeFileSync;`],
      ["a feature writes by fs.promises", FEATURE, `import fs from "node:fs"; fs.promises.mkdir;`],
      ["a feature writes through Bun", FEATURE, `Bun.write("check.json", "");`],
      ["a feature writes to a Bun file", FEATURE, `Bun.file("check.json").write("");`],
      ["the adapter appends to a file", ADAPTER, `import { appendFile } from "node:fs/promises";`],
      ["a feature fetches", FEATURE, `await fetch("https://example.com");`],
      ["a feature packs fetch into an object", FEATURE, "export const io = { fetch };"],
      ["a feature fetches through globalThis", FEATURE, `globalThis.fetch("https://example.com");`],
      ["a feature imports fetch from bun", FEATURE, `import { fetch } from "bun";`],
      ["the adapter opens a web socket", ADAPTER, `new WebSocket("wss://example.com");`],
      ["the adapter opens a socket", ADAPTER, `import { connect } from "node:net";`],
      ["a feature imports https lazily", FEATURE, `await import("node:https");`],
      ["a feature looks up a name", FEATURE, `import { lookup } from "node:dns/promises";`],
      ["a feature starts a server", FEATURE, "Bun.serve({ fetch: handle });"],
      ["a test fetches", core("gate/check.test.ts"), `await fetch("https://example.com");`],
    ],
  };
  const cases = Object.entries(PLANTED).flatMap(([rule, rows]) =>
    rows.map(([what, path, source]) => ({ rule: rule as Rule, what, path, source }))
  );

  test.each(cases)("$rule: catches it when $what", ({ rule, path, source }) => {
    const violations = checkArchitecture(repoWith({ [path]: source }), MANIFESTS);

    expect(violations).not.toEqual([]);
    expect(new Set(violations.map((v) => v.rule))).toEqual(new Set([rule]));
  });

  test("catches child_process without its node: prefix, which is also undeclared", () => {
    const violations = checkArchitecture(
      repoWith({ [FEATURE]: `import "child_process";` }),
      MANIFESTS
    );

    expect(violations.map((v) => v.rule).sort()).toEqual(["dependencies", "owners"]);
  });
});
