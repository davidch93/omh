// Drives session `s1` of a started OMH as the host would, and reads what OMH made of it.
import { randomUUID } from "node:crypto";
import { NOTHING_SPENT, type QuestState } from "../graph/quest";
import type { FakeCall, FakeToolResult, ToolBeforeOutcome } from "../host/fake";
import { AGENT, type Idle, type ToolCall, type UserPrompt } from "../host/types";
import type { LongEffectContext } from "../runtime/module";
import type { RowOf, TraceRow } from "../trace/rows";
import type { Started } from "./start";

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
