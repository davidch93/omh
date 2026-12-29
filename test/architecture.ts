import { dirname, join, normalize } from "node:path/posix";
import { type Facts, isTestCode, readFacts, type SourceFile, type Use } from "./source-facts";

/** The workspace packages each package may import. A new package must be placed here. */
const PACKAGE_IMPORTS: Readonly<Record<string, readonly string[]>> = {
  "@omh/assets": [],
  "@omh/core": ["@omh/assets"],
  "@omh/opencode2": ["@omh/core"],
};

/** Only an adapter may import an OpenCode package. */
const ADAPTERS: ReadonlySet<string> = new Set(["@omh/opencode2"]);
const HOST_PACKAGE = /^@?opencode/;

const CORE_SRC = "packages/core/src/";

/**
 * Core's layers, lowest first. A file imports only from its own layer or a lower one. Each entry is
 * a top-level module: a file, or the folder it grows into (`budget.ts` → `budget/`).
 */
const LAYERS = [
  { name: "kernel", modules: ["config", "graph"] },
  {
    name: "infrastructure",
    modules: [
      "host",
      "proc",
      "git",
      "shell-line",
      "calls",
      "at-work",
      "paths",
      "files",
      "trace",
      "text",
      "share",
      "errors",
    ],
  },
  { name: "runtime", modules: ["runtime"] },
  {
    name: "features",
    modules: [
      "gate",
      "ship",
      "review",
      "verify",
      "conductor",
      "slash-commands",
      "scouts",
      "readonly",
      "budget",
      "untested",
      "report",
    ],
  },
  { name: "composition", modules: ["index", "testing", "plugin"] },
] as const;

/** No I/O, host, clock or randomness. `globalThis` and `global` reach all the others. */
const KERNEL_GLOBALS: ReadonlySet<string> = new Set([
  "Bun",
  "process",
  "crypto",
  "Date",
  "performance",
  "setTimeout",
  "setInterval",
  "globalThis",
  "global",
]);
const KERNEL_MEMBERS: ReadonlySet<string> = new Set(["Math.random"]);

const PROCESS_OWNER = "packages/core/src/proc.ts";
const SPAWNERS: ReadonlySet<string> = new Set(["Bun.spawn", "Bun.spawnSync", "Bun.$"]);
const CHILD_PROCESS: ReadonlySet<string> = new Set(["node:child_process", "child_process"]);
const ENV_READS: ReadonlySet<string> = new Set(["process.env", "Bun.env", "import.meta.env"]);
/** What opens a connection, which no file may: `docs/explanation/security.md` tells users so. */
const NETWORK_MODULE = /^node:(dgram|dns|https?|http2|net|tls)(\/|$)/;
const NETWORK_GLOBALS: ReadonlySet<string> = new Set(["fetch", "WebSocket"]);
const NETWORK_MEMBER =
  /^((globalThis|global)\.(fetch|WebSocket)|Bun\.(connect|dns|fetch|listen|postgres|redis|RedisClient|s3|S3Client|serve|sql|SQL|udpSocket|WebView))$/;
const FILE_OWNER = "packages/core/src/files.ts";
/**
 * `fs.promises` and `Bun.file` count whole, since both can write. `mkdtemp` is not one: its directory
 * is the user's alone, so what goes in there, such as the copy of git's index, is too.
 */
const FILE_MAKERS =
  /^(fs\.(appendFile|createWriteStream|mkdir|open|writeFile)(Sync)?|fs\.promises|Bun\.(file|write))$/;
const RUNTIME = "packages/core/src/runtime/";
const STORE = `${RUNTIME}store.ts`;
/** All that a feature codes against. `plugin.ts` wires the rest of `runtime/`. */
const RUNTIME_CONTRACT = `${RUNTIME}module.ts`;

export interface Manifest {
  dir: string;
  name: string;
  /** Every name under `dependencies`, `devDependencies` and `peerDependencies`. */
  dependencies: readonly string[];
  exports: Readonly<Record<string, string>>;
}

export type Rule = "dependencies" | "entries" | "layers" | "owners";

export interface Violation {
  rule: Rule;
  at: string;
  message: string;
}

type Target =
  | { kind: "file"; path: string }
  | { kind: "package"; name: string; subpath: string }
  | { kind: "builtin" };

interface Repo {
  paths: ReadonlySet<string>;
  manifests: readonly Manifest[];
  envReaders: ReadonlySet<string>;
  report: (rule: Rule, facts: Facts, use: Use, message: string) => void;
}

export function checkArchitecture(
  files: readonly SourceFile[],
  manifests: readonly Manifest[]
): Violation[] {
  const violations: Violation[] = [];
  const repo: Repo = {
    paths: new Set(files.map((file) => file.path)),
    manifests,
    envReaders: new Set([
      PROCESS_OWNER,
      ...manifests.filter((m) => ADAPTERS.has(m.name)).map((m) => `${m.dir}/src/index.ts`),
    ]),
    report: (rule, facts, use, message) =>
      violations.push({ rule, at: `${facts.path}:${use.line}`, message }),
  };
  for (const manifest of manifests) {
    if (!(manifest.name in PACKAGE_IMPORTS)) {
      const at = `${manifest.dir}/package.json`;
      const message = `${manifest.name} is not in PACKAGE_IMPORTS: add the packages it may import`;
      violations.push({ rule: "dependencies", at, message });
    }
  }
  const all = files.map(readFacts);
  for (const facts of all) {
    const manifest = manifests.find((m) => facts.path.startsWith(`${m.dir}/`));
    if (manifest) checkImports(facts, manifest, repo);
    if (facts.path.startsWith(CORE_SRC)) checkLayers(facts, repo);
    checkOwners(facts, repo);
  }
  checkFeatureCycles(all, repo);
  return violations;
}

function resolve(from: string, specifier: string, paths: ReadonlySet<string>): Target {
  if (specifier.startsWith(".")) {
    // A `.js` specifier names its `.ts` file, as TypeScript's bundler resolution reads it.
    const base = normalize(join(dirname(from), specifier)).replace(/\.js$/, "");
    const path = [base, `${base}.ts`].find((candidate) => paths.has(candidate));
    return { kind: "file", path: path ?? base };
  }
  if (specifier === "bun" || /^(bun|node):/.test(specifier)) return { kind: "builtin" };
  const parts = specifier.split("/");
  const size = specifier.startsWith("@") ? 2 : 1;
  const rest = parts.slice(size).join("/");
  return {
    kind: "package",
    name: parts.slice(0, size).join("/"),
    subpath: rest ? `./${rest}` : ".",
  };
}

function checkImports(facts: Facts, manifest: Manifest, repo: Repo): void {
  for (const use of facts.imports) {
    const target = resolve(facts.path, use.name, repo.paths);
    if (target.kind === "package") checkPackageImport(facts, use, target, manifest, repo);
    const outside =
      target.kind === "file" &&
      (!target.path.startsWith(`${manifest.dir}/`) || target.path.includes("/node_modules/"));
    if (outside) {
      repo.report(
        "entries",
        facts,
        use,
        `${use.name} reaches into another package: import its entry`
      );
    }
    const file = targetFile(target, repo.manifests);
    if (!facts.isTest && file !== undefined && isTestCode(file)) {
      repo.report("entries", facts, use, `${use.name} is test code, imported by production code`);
    }
  }
}

function checkPackageImport(
  facts: Facts,
  use: Use,
  target: { name: string; subpath: string },
  manifest: Manifest,
  repo: Repo
): void {
  if (target.name === manifest.name) return;
  const workspace = repo.manifests.find((m) => m.name === target.name);
  if (HOST_PACKAGE.test(target.name) && !ADAPTERS.has(manifest.name)) {
    repo.report("dependencies", facts, use, `only an adapter imports ${target.name}`);
  } else if (workspace && !PACKAGE_IMPORTS[manifest.name]?.includes(target.name)) {
    repo.report("dependencies", facts, use, `${manifest.name} may not import ${target.name}`);
  } else if (!manifest.dependencies.includes(target.name)) {
    repo.report(
      "dependencies",
      facts,
      use,
      `${target.name} is not declared in ${manifest.dir}/package.json`
    );
  } else if (workspace && !(target.subpath in workspace.exports)) {
    repo.report("entries", facts, use, `${target.name} does not export ${target.subpath}`);
  }
}

function targetFile(target: Target, manifests: readonly Manifest[]): string | undefined {
  if (target.kind === "file") return target.path;
  if (target.kind === "builtin") return undefined;
  const manifest = manifests.find((m) => m.name === target.name);
  const entry = manifest?.exports[target.subpath];
  return manifest && entry ? normalize(join(manifest.dir, entry)) : undefined;
}

/** The top-level file or folder under core's `src/`, without `.ts`, `.test.ts` or `.d.ts`. */
function moduleOf(path: string): string {
  const [top = ""] = path.slice(CORE_SRC.length).split("/");
  return top.replace(/(\.test|\.d)?\.ts$/, "");
}

type LayerName = (typeof LAYERS)[number]["name"];

interface Layer {
  /** 0 is the kernel. */
  rank: number;
  name: LayerName;
}

function layerOf(path: string): Layer | undefined {
  const module = moduleOf(path);
  const rank = LAYERS.findIndex((layer) => (layer.modules as readonly string[]).includes(module));
  const layer = LAYERS[rank];
  return layer && { rank, name: layer.name };
}

const isFeature = ({ path }: Facts) =>
  path.startsWith(CORE_SRC) && layerOf(path)?.name === "features";

interface CoreTarget {
  path: string;
  module: string;
  layer: Layer | undefined;
}

/**
 * Each import of a core file, with its target when that target is also in core. An import of
 * `@omh/core` by name lands on the file its `exports` entry names, so it is layered too.
 */
function coreImports(facts: Facts, repo: Repo): { use: Use; target: CoreTarget | undefined }[] {
  return facts.imports.map((use) => {
    const path = targetFile(resolve(facts.path, use.name, repo.paths), repo.manifests);
    if (!path?.startsWith(CORE_SRC)) return { use, target: undefined };
    return { use, target: { path, module: moduleOf(path), layer: layerOf(path) } };
  });
}

interface Seal {
  scope: string;
  admits: (target: CoreTarget | undefined) => boolean;
}

/** The kernel and host/ may import only their own files, and zod. */
function sealOf(module: string, layer: Layer): Seal | undefined {
  if (layer.name === "kernel") {
    return { scope: "the kernel", admits: (target) => target?.layer?.name === "kernel" };
  }
  if (module === "host") return { scope: "host/", admits: (target) => target?.module === "host" };
  return undefined;
}

const isZod = (specifier: string) => specifier === "zod" || specifier.startsWith("zod/");

function checkLayers(facts: Facts, repo: Repo): void {
  if (facts.isTest) return;
  const module = moduleOf(facts.path);
  const layer = layerOf(facts.path);
  if (!layer) {
    repo.report(
      "layers",
      facts,
      { name: module, line: 1 },
      `${module} is in no layer: add it to LAYERS`
    );
    return;
  }
  const seal = sealOf(module, layer);
  for (const { use, target } of coreImports(facts, repo)) {
    if (target?.layer && target.layer.rank > layer.rank) {
      repo.report("layers", facts, use, `${use.name} is in the higher ${target.layer.name} layer`);
    }
    if (seal && !seal.admits(target) && !isZod(use.name)) {
      repo.report(
        "layers",
        facts,
        use,
        `${seal.scope} imports only its own files and zod, not ${use.name}`
      );
    }
  }
  if (layer.name === "kernel") checkKernelPurity(facts, repo);
}

function checkKernelPurity(facts: Facts, repo: Repo): void {
  const impure = [
    ...facts.globals.filter((use) => KERNEL_GLOBALS.has(use.name)),
    ...facts.members.filter((use) => KERNEL_MEMBERS.has(use.name)),
  ];
  for (const use of impure) repo.report("layers", facts, use, `the kernel is pure: no ${use.name}`);
}

type Edges = Map<string, Map<string, { facts: Facts; use: Use }>>;

/** Feature → feature imports from production code, keeping the first import as evidence. */
function featureEdges(all: readonly Facts[], repo: Repo): Edges {
  const edges: Edges = new Map();
  for (const facts of all.filter((file) => !file.isTest && isFeature(file))) {
    const from = moduleOf(facts.path);
    const out = edges.get(from) ?? new Map();
    for (const { use, target } of coreImports(facts, repo)) {
      const intoOtherFeature = target?.layer?.name === "features" && target.module !== from;
      if (intoOtherFeature && !out.has(target.module)) out.set(target.module, { facts, use });
    }
    edges.set(from, out);
  }
  return edges;
}

function checkFeatureCycles(all: readonly Facts[], repo: Repo): void {
  const edges = featureEdges(all, repo);
  for (const cycle of findCycles(edges)) {
    const closing = edges.get(cycle.at(-2) ?? "")?.get(cycle.at(-1) ?? "");
    if (!closing) continue;
    repo.report(
      "layers",
      closing.facts,
      closing.use,
      `features import in a cycle: ${cycle.join(" → ")}`
    );
  }
}

function findCycles(edges: ReadonlyMap<string, ReadonlyMap<string, unknown>>): string[][] {
  const done = new Set<string>();
  const cycles: string[][] = [];
  const visit = (node: string, path: readonly string[]): void => {
    const start = path.indexOf(node);
    if (start >= 0) {
      cycles.push([...path.slice(start), node]);
      return;
    }
    if (done.has(node)) return;
    for (const next of edges.get(node)?.keys() ?? []) visit(next, [...path, node]);
    done.add(node);
  };
  for (const node of [...edges.keys()].sort()) visit(node, []);
  return cycles;
}

function checkRuntimeImport(facts: Facts, use: Use, target: string, repo: Repo): void {
  if (!target.startsWith(RUNTIME) || facts.path.startsWith(RUNTIME)) return;
  if (target === STORE) {
    repo.report("owners", facts, use, "only runtime/ imports the store");
  } else if (target !== RUNTIME_CONTRACT && isFeature(facts)) {
    repo.report(
      "owners",
      facts,
      use,
      `a feature imports only module.ts of runtime/, not ${use.name}`
    );
  }
}

function checkOwners(facts: Facts, repo: Repo): void {
  for (const use of facts.imports) {
    const target = resolve(facts.path, use.name, repo.paths);
    if (target.kind === "file") checkRuntimeImport(facts, use, target.path, repo);
    if (CHILD_PROCESS.has(use.name) && facts.path !== PROCESS_OWNER) {
      repo.report("owners", facts, use, `only proc.ts starts a process, not ${use.name}`);
    }
  }
  for (const use of facts.members) checkMemberOwner(facts, use, repo);
  checkNetwork(facts, repo);
}

function checkNetwork(facts: Facts, repo: Repo): void {
  const connects = [
    ...facts.imports.filter((use) => NETWORK_MODULE.test(use.name)),
    ...facts.globals.filter((use) => NETWORK_GLOBALS.has(use.name)),
    ...facts.members.filter((use) => NETWORK_MEMBER.test(use.name)),
  ];
  for (const use of connects) {
    repo.report("owners", facts, use, `OMH opens no network connection: no ${use.name}`);
  }
}

function checkMemberOwner(facts: Facts, use: Use, repo: Repo): void {
  if (SPAWNERS.has(use.name) && facts.path !== PROCESS_OWNER) {
    repo.report("owners", facts, use, `only proc.ts starts a process, not ${use.name}`);
  }
  if (ENV_READS.has(use.name) && !repo.envReaders.has(facts.path)) {
    repo.report("owners", facts, use, `only proc.ts and an adapter's entry read ${use.name}`);
  }
  if (FILE_MAKERS.test(use.name) && !facts.isTest && facts.path !== FILE_OWNER) {
    repo.report("owners", facts, use, `only core's files.ts makes a file, not ${use.name}`);
  }
}
