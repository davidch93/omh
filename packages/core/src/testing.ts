// Test-only entry, `@omh/core/testing`. Production code never imports it: the boundary test checks.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Config, parseConfig } from "./config";
import { firstQuest, type QuestState } from "./graph/quest";
import type { Join, StopFacts } from "./graph/types";
import { run } from "./proc";

export type {
  FakeCall,
  FakeDriver,
  FakeExec,
  FakeHelper,
  FakeHost,
  FakeScripts,
  ToolBeforeOutcome,
} from "./host/fake";
export { createFakeHost } from "./host/fake";

/** Session `s1`'s first quest, started at `build` on tree `t0`, with `overrides` on top. */
export function questState(overrides: Partial<QuestState> = {}): QuestState {
  const start = { ask: "Fix the failing test", tree: "t0", node: "build", at: 0 } as const;
  return { ...firstQuest("s1", start), ...overrides };
}

/** The config `options` parse to. Throws if they are invalid. */
export function configOf(options: unknown = {}): Config {
  const result = parseConfig(options);
  if (result.kind !== "ok") throw new Error(result.error);
  return result.config;
}

/** A stop on tree `t1`, changed since `t0`, with nothing pending and no review due. */
export function stopFacts(overrides: Partial<StopFacts> = {}): StopFacts {
  return {
    tree: "t1",
    changed: true,
    guardFlags: [],
    needsReview: false,
    reviewCovers: false,
    asking: false,
    goalActive: false,
    background: { reports: 0, shells: 0 },
    ...overrides,
  };
}

/** A green join on tree `t1`: the check passed and no Critic ran. */
export function joinFacts(overrides: Partial<Join> = {}): Join {
  return { tree: "t1", check: "pass", critic: "skipped", ...overrides };
}

/** A new empty directory, removed with its contents when its `await using` binding ends. */
export async function tempDir(): Promise<AsyncDisposable & { path: string }> {
  const path = await mkdtemp(join(tmpdir(), "omh-"));
  return { path, [Symbol.asyncDispose]: () => rm(path, { recursive: true, force: true }) };
}

export interface GitRepo extends AsyncDisposable {
  path: string;
  /** Runs git in the repo, with an author set and signing off, and returns its stdout. Throws on a non-zero exit. */
  git: (...args: string[]) => Promise<string>;
}

/** A new empty git repo, removed with its contents when its `await using` binding ends. */
export async function gitRepo(): Promise<GitRepo> {
  const dir = await tempDir();
  const identity = ["-c", "user.name=OMH", "-c", "user.email=omh@example.com"];
  const git = async (...args: string[]) => {
    const argv = ["git", ...identity, "-c", "commit.gpgsign=false", ...args];
    const result = await run(argv, { cwd: dir.path, timeoutMs: 10_000 });
    if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    return result.stdout;
  };
  try {
    await git("init", "-q");
  } catch (failure) {
    await dir[Symbol.asyncDispose]();
    throw failure;
  }
  return { path: dir.path, git, [Symbol.asyncDispose]: dir[Symbol.asyncDispose] };
}
