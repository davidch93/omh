// Test-only entry, `@omh/core/testing`. Production code never imports it: the boundary test checks.
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAST, nameOf, type Role } from "@omh/assets";
import { type Config, parseConfig } from "./config";
import { treeHash } from "./git";
import { firstQuest } from "./graph/new-quest";
import { NOTHING_SPENT, QUEST_VERSION, type QuestState } from "./graph/quest";
import type { Join, StopFacts } from "./graph/types";
import {
  createFakeHost,
  type FakeCall,
  type FakeDriver,
  type FakeExec,
  type FakeScripts,
  type FakeToolResult,
  type ToolBeforeOutcome,
} from "./host/fake";
import { AGENT, type ExecOptions, type Idle, type ToolCall, type UserPrompt } from "./host/types";
import { type StartInput, type Stop, start } from "./plugin";
import { run } from "./proc";
import type {
  FeatureContext,
  LongEffectContext,
  ModuleContext,
  OmhModule,
  RunnerParts,
} from "./runtime/module";
import type { RowOf, TraceRow } from "./trace/rows";

export type { FakeExec, FakeHelper, FakeScripts } from "./host/fake";
export { createFakeHost } from "./host/fake";
export { CRITIC_PERMISSIONS, READ_ONLY } from "./readonly";

/** Session `s1`'s first quest, started at `build` on tree `t0`, with `overrides` on top. */
export function questState(overrides: Partial<QuestState> = {}): QuestState {
  const ask = "Fix the failing test";
  const start = { ask, tree: "t0", node: "build", at: 0, spent: NOTHING_SPENT } as const;
  return { ...firstQuest("s1", start), ...overrides };
}

/** A state with every field set, so a test sees what is kept of each: `tsc` fails when one is left out. */
export function fullState(): Required<QuestState> {
  const receipt = { command: "bun run check", exit: 0, tree: "t1", tail: "12 pass\n0 fail\n" };
  const spent = { input: 90_000, cacheRead: 400_000, output: 30_000, usd: 1.25 };
  return {
    v: QUEST_VERSION,
    session: "s1",
    quest: 3,
    ask: "Fix the failing test",
    followUps: ["Also keep the old flag working", { question: "Rename the flag?", answer: "No" }],
    earlierAsks: ["Add the flag"],
    node: "verify",
    startTree: "t0",
    readyTree: "t2",
    shippedTree: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
    shippedWork: "t3",
    elsewhereRefused: true,
    lastJoin: { tree: "t2", check: "pass", toolCalls: 38, moved: true },
    shells: 1,
    reopened: 2,
    outcome: "ready",
    receipts: [
      { ...receipt, ms: 4_210, at: 1_000, by: "agent", callId: "m1/c1" },
      { ...receipt, exit: null, tree: "t2", tail: "", ms: 4_210, at: 1_000, by: "omh" },
    ],
    reviews: [
      {
        tree: "t1",
        verdict: "fix",
        defects: [{ path: "src/login.ts", line: 12, severity: "blocking", why: "Drops the flag" }],
        overruled: true,
      },
    ],
    earlierReviews: [{ tree: "t0", verdict: "ship", defects: [] }],
    attempts: { fix: 2, lastFailure: "9f1c" },
    budget: {
      tokens: 120_000,
      usd: 1.25,
      seen: {
        s1: spent,
        "critic-1": { input: 20_000, cacheRead: 0, output: 1_500, usd: 0.1 },
      },
    },
    stats: {
      startedAt: 1,
      toolCalls: 40,
      editCalls: 6,
      firstEditAt: 2,
      toolMs: 95_000,
      steps: 31,
      readyAt: 900_000,
    },
    question: "escalation",
    held: {
      ask: "Push it",
      followUps: [{ question: "To main?", answer: "Yes" }],
      tree: "t2",
      at: 901_000,
    },
  };
}

/** The config `options` parse to. Throws if they are invalid. */
export function configOf(options: unknown = {}): Config {
  const result = parseConfig(options);
  if (result.kind !== "ok") throw new Error(result.error);
  return result.config;
}

/** A stop on tree `t1`, changed since `t0`, with nothing pending. */
export function stopFacts(overrides: Partial<StopFacts> = {}): StopFacts {
  return {
    tree: "t1",
    changed: true,
    needsCheck: true,
    asking: false,
    goalActive: false,
    background: { reports: 0, shells: 0 },
    checking: false,
    ...overrides,
  };
}

/** A green join on tree `t1`: the check had passed before the stop. */
export function joinFacts(overrides: Partial<Join> = {}): Join {
  return { tree: "t1", check: "pass", ranCheck: false, ...overrides };
}

/** Freezes `value` and everything it holds, so a mutation throws. */
export function frozen<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    Object.freeze(value);
    for (const inner of Object.values(value)) frozen(inner);
  }
  return value;
}

/** A new empty directory, removed with its contents when its `await using` binding ends. */
export async function tempDir(): Promise<AsyncDisposable & { path: string }> {
  const path = await mkdtemp(join(tmpdir(), "omh-"));
  return { path, [Symbol.asyncDispose]: () => rm(path, { recursive: true, force: true }) };
}

/** The hash of the work tree in `dir`. Throws if git can't hash it. */
export async function treeOf(dir: string): Promise<string> {
  const hashed = await treeHash(dir);
  if (hashed.kind === "failed") throw new Error(hashed.reason);
  return hashed.tree;
}

/** What the mode of `path` lets the group and other accounts do: 0 is nothing, under any umask. */
export async function openBits(path: string): Promise<number> {
  return (await stat(path)).mode & 0o077;
}

export interface GitRepo extends AsyncDisposable {
  path: string;
  /** Runs git in the repo with an author set and commit signing off. Throws on a non-zero exit. */
  git: (...args: string[]) => Promise<string>;
}

/** A new empty git repo, removed with its contents when its `await using` binding ends. */
export async function gitRepo(): Promise<GitRepo> {
  const dir = await tempDir();
  const git = gitIn(dir.path);
  try {
    await git("init", "-q");
  } catch (failure) {
    await dir[Symbol.asyncDispose]();
    throw failure;
  }
  return { path: dir.path, git, [Symbol.asyncDispose]: dir[Symbol.asyncDispose] };
}

/**
 * A new worktree of `repo`, which must have a commit, removed when its `await using` binding ends. It
 * is on a new branch at `HEAD`, unless `args` for `git worktree add` say otherwise. Its path is
 * resolved through links, as OMH names one.
 */
export async function linkedWorktree(repo: GitRepo, ...args: string[]): Promise<GitRepo> {
  const dir = await tempDir();
  const path = await realpath(dir.path);
  try {
    await repo.git("worktree", "add", "-q", path, ...args);
  } catch (failure) {
    await dir[Symbol.asyncDispose]();
    throw failure;
  }
  return {
    path,
    git: gitIn(path),
    [Symbol.asyncDispose]: async () => {
      await repo.git("worktree", "remove", "--force", path);
    },
  };
}

function gitIn(cwd: string): GitRepo["git"] {
  const identity = ["-c", "user.name=OMH", "-c", "user.email=omh@example.com"];
  return async (...args) => {
    const argv = ["git", ...identity, "-c", "commit.gpgsign=false", ...args];
    const result = await run(argv, { cwd, timeoutMs: 10_000 });
    if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    return result.stdout;
  };
}

/**
 * OMH's own run of the check, as the adapter makes it: the real `/bin/sh`, with no `pipefail` and
 * both streams in one. As a fake host's `exec`, it gives the exit code that shell gives.
 */
export async function shExec(
  command: string,
  { cwd, timeoutMs }: Pick<ExecOptions, "cwd" | "timeoutMs">
): Promise<FakeExec> {
  const done = await run(["/bin/sh", "-c", `exec 2>&1\n${command}`], { cwd, timeoutMs });
  return { exitCode: done.exitCode, output: done.stdout };
}

/**
 * Runner pieces that finish at once: facts from `stopFacts()`, green joins, notices named for their
 * template, and questions offering both choices.
 */
export function stubParts(): RunnerParts {
  const notice = (template: string) => () => ({ label: `OMH ${template}`, text: template });
  const question = (kind: string) => () => ({
    title: kind,
    text: `${kind}?`,
    options: [
      { id: "continue" as const, label: "Continue" },
      { id: "stop" as const, label: "Stop" },
    ],
  });
  return {
    facts: async () => ({ kind: "ok", stop: stopFacts() }),
    effects: { verify: async () => joinFacts() },
    notices: { verifying: notice("verifying"), green: notice("green"), red: notice("red") },
    questions: { escalation: question("escalation") },
  };
}

export interface Started extends AsyncDisposable {
  repo: GitRepo;
  driver: FakeDriver;
  /** The context every module got. */
  ctx: ModuleContext;
  stop: Stop;
  /** The trace's rows, in file order. */
  rows(): Promise<TraceRow[]>;
}

export interface StartOptions extends Omit<StartInput, "directory"> {
  /** Where it starts, such as a `linkedWorktree`, and gone with it. A new repo when left out. */
  repo?: GitRepo;
  script?: FakeScripts;
  modules?: readonly OmhModule[];
  /** `stubParts()` when left out. */
  parts?: (ctx: FeatureContext) => RunnerParts;
}

const ROLES = Object.keys(CAST) as Role[];

/**
 * What OMH said so far that names an agent wrongly for its reader (#129): a model's text with a
 * character's name in it, and a label or a question with a role that has no character beside it.
 */
function misnamed({ shown, read, agent }: FakeDriver): string[] {
  const prompts = Object.values(AGENT).map(
    (id) => agent(id, { id, mode: "subagent" })?.prompt ?? ""
  );
  const names = ROLES.flatMap((role) => CAST[role].character.split(" "));
  const isBare = (text: string) => (role: Role) =>
    text.replaceAll(nameOf(role, "user"), "").includes(CAST[role].role);
  return [
    ...[...prompts, ...read].filter((text) => names.some((name) => text.includes(name))),
    ...shown.filter((text) => ROLES.some(isBare(text))),
  ];
}

/**
 * OMH started on the fake host in a git repo, both gone when its `await using` binding ends. That end
 * throws if OMH named an agent wrongly for a reader, so every session a test runs checks it.
 */
export async function startOnFake(options: StartOptions = {}): Promise<Started> {
  const { script, modules = [], parts = stubParts, repo = await gitRepo(), ...input } = options;
  const { host, driver } = createFakeHost(script);
  let ctx: ModuleContext | undefined;
  const probe: OmhModule = {
    name: "probe",
    register: (context) => {
      ctx = context;
    },
  };
  try {
    const stop = await start(host, { ...input, directory: repo.path }, [...modules, probe], parts);
    if (ctx === undefined) throw new Error("startOnFake: OMH registered no module");
    const { trace } = ctx;
    return {
      repo,
      driver,
      ctx,
      stop,
      rows: async () => {
        const read = await trace.read();
        if (read.kind === "failed") throw new Error(read.reason);
        return read.rows;
      },
      [Symbol.asyncDispose]: async () => {
        // Before the stop, which releases the agents.
        const wrong = misnamed(driver);
        await stop().catch(() => undefined);
        await repo[Symbol.asyncDispose]();
        if (wrong.length > 0) {
          throw new Error(`named an agent wrongly for its reader (#129):\n${wrong.join("\n")}`);
        }
      },
    };
  } catch (failure) {
    await repo[Symbol.asyncDispose]();
    throw failure;
  }
}

/** The quest in session `s1`. Throws if there is none. */
export async function questOf({ ctx }: Pick<Started, "ctx">): Promise<QuestState> {
  const state = await ctx.runner.read("s1");
  if (state === undefined) throw new Error("no quest in s1");
  return state;
}

/** What a long effect gets to work on the quest in `s1` with. */
export const effectOf = (
  { ctx }: Pick<Started, "ctx">,
  signal = new AbortController().signal
): Pick<LongEffectContext, "signal" | "update"> => ({
  signal,
  update: (fn) => ctx.runner.update("s1", fn),
});

/** The trace's rows of one kind, in file order. */
export async function rowsOf<K extends TraceRow["kind"]>(
  { rows }: Pick<Started, "rows">,
  kind: K
): Promise<RowOf<K>[]> {
  return (await rows()).filter((row): row is RowOf<K> => row.kind === kind);
}

/** The calls OMH made of one port method, in order. */
export const callsTo = <M extends FakeCall["method"]>(
  { driver }: Pick<Started, "driver">,
  method: M
): Extract<FakeCall, { method: M }>[] =>
  driver.calls.filter((call): call is Extract<FakeCall, { method: M }> => call.method === method);

/** A prompt to the Conductor in primary session `s1`, with a new id, so it is no repeat. */
export function userPrompt(text: string, overrides: Partial<UserPrompt> = {}): UserPrompt {
  const id = randomUUID();
  const session = { id: "s1" };
  return { id, session, text, agent: AGENT.conductor, spent: NOTHING_SPENT, ...overrides };
}

/**
 * The Conductor's shell call in `s1`, with a new id, at the repo's top level as the host names it. It
 * is the only call of its step, unless `overrides` names one.
 */
export function shell(
  { repo }: Pick<Started, "repo">,
  command: string,
  overrides: Partial<ToolCall> = {}
): ToolCall {
  const ids = { id: randomUUID(), step: randomUUID(), session: { id: "s1" } };
  const call = { ...ids, tool: "shell", agent: AGENT.conductor };
  return { ...call, kind: "shell", command, cwd: repo.path, ...overrides } as ToolCall;
}

/**
 * `call` through the tool hooks as the host runs it: exit 0 in a second, unless `result` says. A
 * refused call never runs, so it has no result.
 */
export async function ran(
  { driver }: Pick<Started, "driver">,
  call: ToolCall,
  result: Partial<FakeToolResult> = {}
): Promise<ToolBeforeOutcome> {
  const before = await driver.emitToolBefore(call);
  if (before.kind === "allowed") {
    await driver.emitToolAfter(call, { exitCode: 0, output: "", ms: 1_000, ...result });
  }
  return before;
}

/** A question of the Conductor's in `s1` that the user answered. */
export async function asked(
  omh: Pick<Started, "driver" | "repo">,
  question: string,
  answer: string,
  call: Partial<ToolCall> = {}
): Promise<void> {
  const asking = shell(omh, "", { tool: "question", kind: "read", ...call } as ToolCall);
  const answered = [{ question, answer }];
  await ran(omh, asking, { exitCode: null, output: "", answered, ms: null });
}

/** A stop of the Conductor in primary session `s1`, with no job running. */
export function conductorIdle(overrides: Partial<Idle> = {}): Idle {
  return {
    session: { id: "s1" },
    agent: AGENT.conductor,
    cwd: "/repo",
    background: { reports: 0, shells: [] },
    ...overrides,
  };
}
