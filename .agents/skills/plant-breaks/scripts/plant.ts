// `bun plant.ts <breaks file> [test path]...`: plants each break in a copy of this checkout,
// runs the tests that reach the broken file, and says which breaks no test catches. SKILL.md beside it
// has the file's format. The checkout itself is never edited.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = realpathSync(resolve(import.meta.dir, "../../../.."));
/** Trials at a time: more of them, and tests time out that would pass, so a break looks caught. */
const QUICK = 3;
const WHOLE = 2;
/** The whole suite takes a minute beside another run of it. Past this, a break made it hang. */
const HANGS_MS = 400_000;
/** bun's line for a test that failed, with its groups. */
const FAILED = /^\(fail\) (.+?)(?: \[[\d.]+ ?m?s\])?$/gm;
/** `.git` stays out: in a worktree it is a link, and git in a copy would then write to the real one. */
const LEFT_OUT = new Set([".git", ".claude", ".idea", "node_modules"]);

interface Edit {
  file: string;
  from: string;
  to: string;
}
interface Break {
  name: string;
  edits: Edit[];
}
type Verdict =
  | { kind: "caught"; by: string }
  | { kind: "survived" }
  /** It proves nothing about the tests. */
  | { kind: "void"; why: string };

const [breaksFile, ...named] = process.argv.slice(2);
if (breaksFile === undefined) {
  console.error("usage: bun plant.ts <breaks file> [test path]...");
  process.exit(1);
}
const breaks = parse(readFileSync(breaksFile === "-" ? 0 : breaksFile, "utf8"));
if (breaks.length === 0) {
  console.error("No break found in the file: SKILL.md beside this script's folder has the format.");
  process.exit(1);
}

const importers = readImports();
const work = mkdtempSync(join(tmpdir(), "omh-plant-"));
const verdicts = new Map<Break, Verdict>();
try {
  const count = Math.min(QUICK, breaks.length) + 1;
  const copies = await Promise.all(Array.from({ length: count }, (_, n) => copyTo(`${work}/${n}`)));
  // Side by side, since each of the two can take half a minute.
  const [control = "", ...others] = copies;
  const near = named.length > 0 ? named : breaks.flatMap((one) => testsOf(one).near);
  await Promise.all([
    proveTyped(control),
    proveGreen(control, near, 2),
    onEach(others, breaks, tryNear),
  ]);
  const left = breaks.filter((one) => verdicts.get(one)?.kind === "survived");
  if (named.length === 0 && left.length > 0) {
    const far = left.flatMap((one) => testsOf(one).far);
    await proveGreen(control, far, 4);
    await onEach(others.slice(0, WHOLE), left, tryFar);
  }
  report();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}

/** Throws if a test is red with no break in the code, since every break would then look caught. */
async function proveGreen(copy: string, tests: string[], workers: number): Promise<void> {
  const { exitCode, output } = await runTests(copy, [...new Set(tests)], workers);
  if (exitCode !== 0) throw new Error(`Red with no break planted:\n${gist(output)}`);
}

/** The same for `tsc`, since every break would then look void. */
async function proveTyped(copy: string): Promise<void> {
  const { exitCode, output } = await typesOf(copy);
  if (exitCode !== 0) throw new Error(`tsc fails with no break planted:\n${output}`);
}

/** A break on the tests closest to it, which are quick and catch most. */
async function tryNear(copy: string, one: Break): Promise<Verdict> {
  return planted(copy, one, async () => {
    const near = await verdictOf(copy, named.length > 0 ? named : testsOf(one).near, 2);
    if (near.kind !== "survived" || (await typesOf(copy)).exitCode === 0) return near;
    return { kind: "void", why: "tsc refuses it" };
  });
}

/** One that they missed, on all other tests that reach it. Alone, since another could hide what it does. */
async function tryFar(copy: string, one: Break): Promise<Verdict> {
  return planted(copy, one, () => verdictOf(copy, testsOf(one).far, 4));
}

async function onEach(
  copies: readonly string[],
  some: readonly Break[],
  attempt: (copy: string, one: Break) => Promise<Verdict>
): Promise<void> {
  const queue = [...some];
  await Promise.all(
    copies.map(async (copy) => {
      for (let one = queue.shift(); one; one = queue.shift()) {
        verdicts.set(
          one,
          await attempt(copy, one).catch((why): Verdict => ({ kind: "void", why: why.message }))
        );
      }
    })
  );
}

/** Runs `work` with the break in the copy, and takes it out again. */
async function planted<T>(copy: string, { edits }: Break, work: () => Promise<T>): Promise<T> {
  const sources = new Map<string, string>();
  try {
    for (const { file, from, to } of edits) {
      const path = join(copy, file);
      if (!existsSync(path)) throw new Error("no such file");
      const source = readFileSync(path, "utf8");
      if (!sources.has(path)) sources.set(path, source);
      const times = from === "" ? 0 : source.split(from).length - 1;
      if (times !== 1) throw new Error(`the old text is there ${times} times, not once`);
      const text = source.replace(from, () => to);
      writeFileSync(path, text);
    }
    return await work();
  } finally {
    for (const [path, source] of sources) writeFileSync(path, source);
  }
}

/** Each block of the file is one edit, and those with the same name are one break. */
function parse(text: string): Break[] {
  const each = /^### (\S+): (.+)\n<{4,}.*\n([\s\S]*?)\n?={4,}\n([\s\S]*?)\n?>{4,}/gm;
  const blocks = [...text.matchAll(each)].map(([, file = "", name = "", from = "", to = ""]) => ({
    name,
    edit: { file, from, to },
  }));
  const byName = Map.groupBy(blocks, ({ name }) => name);
  return [...byName].map(([name, its]) => ({ name, edits: its.map(({ edit }) => edit) }));
}

/** What failed in a run, by name, or the end of what it printed if it got to no test. */
function gist(output: string): string {
  const failed = [...output.matchAll(FAILED)].map(([line]) => line);
  return (failed.length > 0 ? failed : output.trim().split("\n").slice(-10)).join("\n");
}

async function verdictOf(copy: string, tests: string[], workers: number): Promise<Verdict> {
  const { exitCode, output, hung } = await runTests(copy, tests, workers, "--bail");
  if (hung) return { kind: "caught", by: "none: the tests hang" };
  if (exitCode === 0) return { kind: "survived" };
  const [by] = output.matchAll(FAILED);
  if (by) return { kind: "caught", by: by[1] ?? "" };
  const error = /^(error|\w*Error): .+$/m.exec(output)?.[0] ?? output.trim().split("\n").at(-1);
  return { kind: "void", why: `the code doesn't load: ${error}` };
}

async function typesOf(copy: string) {
  const run = Bun.spawn(["bun", "x", "tsc", "--noEmit"], { cwd: copy, stdout: "pipe" });
  const output = await new Response(run.stdout).text();
  return { exitCode: await run.exited, output };
}

async function runTests(
  copy: string,
  tests: readonly string[],
  workers: number,
  ...flags: string[]
) {
  // With no path, bun would run every test there is.
  if (tests.length === 0) return { exitCode: 0, output: "", hung: false };
  const options = [`--parallel=${workers}`, "--timeout", "30000", ...flags];
  const run = Bun.spawn(["bun", "test", ...options, ...tests.map((test) => `./${test}`)], {
    cwd: copy,
    stdout: "pipe",
    stderr: "pipe",
    timeout: HANGS_MS,
  });
  const both = await Promise.all([run.stdout, run.stderr].map((from) => new Response(from).text()));
  const exitCode = await run.exited;
  return { exitCode, output: both.join("\n"), hung: run.signalCode !== null };
}

/** The tests that reach a break: those of its files and those that import them, then all others. */
function testsOf({ edits }: Break): { near: string[]; far: string[] } {
  const files = edits.map(({ file }) => file);
  const seen = new Set(files);
  for (const one of seen) for (const by of importers.get(one) ?? []) seen.add(by);
  const tests = [...seen].filter((path) => path.endsWith(".test.ts"));
  const own = files.map((file) => file.replace(/\.ts$/, ".test.ts"));
  const near = tests.filter(
    (test) => own.includes(test) || files.some((file) => importers.get(file)?.has(test))
  );
  return { near, far: tests.filter((test) => !near.includes(test)) };
}

/** Each source file's importers, types aside, by path from the root. */
function readImports(): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  for (const file of new Bun.Glob("{packages,test}/**/*.ts").scanSync({ cwd: ROOT })) {
    if (file.includes("node_modules")) continue;
    for (const { path } of transpiler.scanImports(readFileSync(join(ROOT, file), "utf8"))) {
      if (!path.startsWith(".") && !path.startsWith("@omh/")) continue;
      const target = relative(ROOT, realpathSync(Bun.resolveSync(path, dirname(join(ROOT, file)))));
      if (!found.has(target)) found.set(target, new Set());
      found.get(target)?.add(file);
    }
  }
  return found;
}

/** A copy of the checkout as it is, uncommitted work too. It links to the dependencies, which it never changes. */
async function copyTo(dir: string): Promise<string> {
  const entries = readdirSync(ROOT).filter((entry) => !LEFT_OUT.has(entry));
  mkdirSync(dir);
  const copied = Bun.spawn(["cp", "-R", ...entries, dir], { cwd: ROOT, stderr: "inherit" });
  if ((await copied.exited) !== 0) throw new Error(`could not copy the checkout to ${dir}`);
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  return dir;
}

function report(): void {
  const all = breaks.map((one) => ({ ...one, verdict: verdicts.get(one) as Verdict }));
  const counts = { caught: 0, survived: 0, void: 0 };
  for (const { verdict } of all) counts[verdict.kind] += 1;
  for (const { name, edits, verdict } of all) {
    if (verdict.kind === "caught") console.log(`caught    ${name}\n            by ${verdict.by}`);
    if (verdict.kind === "survived")
      console.log(`SURVIVED  ${name}\n            ${edits.map(({ file }) => file).join(", ")}`);
    if (verdict.kind === "void") console.log(`void      ${name}\n            ${verdict.why}`);
  }
  const { caught, survived } = counts;
  console.log(`${all.length} breaks: ${caught} caught, ${survived} survived, ${counts.void} void.`);
}
