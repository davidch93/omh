// Test-only entry, `@omh/core/testing`. Production code never imports it: the boundary test checks.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firstQuest, type QuestState } from "./graph/quest";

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

/** A new empty directory, removed with its contents when its `await using` binding ends. */
export async function tempDir(): Promise<AsyncDisposable & { path: string }> {
  const path = await mkdtemp(join(tmpdir(), "omh-"));
  return { path, [Symbol.asyncDispose]: () => rm(path, { recursive: true, force: true }) };
}
