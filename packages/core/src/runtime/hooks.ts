// The host hooks that drive quests (#15). Only the Conductor's primary sessions have quests: a
// prompt, stop or tool call by any other agent, a helper's included, never moves the graph, so a
// user who picks another agent, such as `build`, gets no quest.
import type { AtWork } from "../at-work";
import { type QuestState, withAnswer } from "../graph/quest";
import type { ScopedHost } from "../host/scope";
import { AGENT, type Idle, type SessionRef, type ToolCall, type ToolResult } from "../host/types";
import type { RunnerHandle } from "./runner";

export interface HookDeps {
  host: ScopedHost;
  runner: RunnerHandle;
  atWork: Pick<AtWork, "stopped" | "ended">;
  now: () => number;
  /** The plugin's: a stop it aborts dispatches nothing, and resume takes over. */
  signal: AbortSignal;
}

/** A prompt to the plan agent starts or replans a quest, so it counts beside the Conductor's. */
const PROMPTED = new Set<string>([AGENT.conductor, AGENT.plan]);

export async function registerHooks(deps: HookDeps): Promise<void> {
  const { host, runner, atWork, now, signal: stopped } = deps;
  await host.onUserPrompt(async (prompt) => {
    if (primary(prompt.session) && PROMPTED.has(prompt.agent)) await runner.prompt(prompt);
  });
  await host.onIdle(async (idle, signal) => {
    // Here and not in a feature's hook, which would hear of the stop only after its run of the check.
    atWork.stopped(idle);
    if (byConductor(idle)) await atStop(runner, idle, signal, stopped);
  });
  await host.onRunEnd(async (session) => atWork.ended(session));
  await host.onToolAfter(async (call, result) => {
    if (!byConductor(call)) return;
    const [session, at] = [call.session.id, now()];
    // Not awaited, so no tool call waits on a save, and a failed one loses only what this call adds.
    // Both queue in call order, so an edit that starts the quest a prompt held at `ready` counts
    // in that quest.
    if (call.kind === "edit") runner.edit(session).catch(() => undefined);
    // A question that failed has the host's error as its output, such as that nobody is there to ask.
    const answered = call.kind === "question" && !result.failed;
    const add = (s: QuestState) => {
      const next = counted(s, call, result, at);
      return answered ? withAnswer(next, result.output) : next;
    };
    runner.update(session, add).catch(() => undefined);
  });
}

/**
 * The host holds the run open while a stop's work runs, and a notice posted meanwhile continues the
 * run (#6), so the work runs inside the stop. When the user interrupts, it is dropped, and
 * `interrupted` is dispatched from the abort listener, which runs inside the host's abort: the
 * next stop's `idle` is queued behind it. A plugin stop dispatches nothing, and resume takes over.
 */
async function atStop(runner: RunnerHandle, idle: Idle, signal: AbortSignal, stopped: AbortSignal) {
  const session = idle.session.id;
  const interrupted = () => {
    if (!stopped.aborted) runner.dispatch(session, { on: "interrupted" }).catch(() => undefined);
  };
  signal.addEventListener("abort", interrupted, { once: true });
  try {
    await (await runner.dispatch(session, { on: "idle", idle }, signal)).settled;
  } finally {
    signal.removeEventListener("abort", interrupted);
  }
}

function counted(s: QuestState, call: ToolCall, result: ToolResult, at: number): QuestState {
  const edit = call.kind === "edit";
  const stats = {
    ...s.stats,
    toolCalls: s.stats.toolCalls + 1,
    toolMs: s.stats.toolMs + (result.ms ?? 0),
    editCalls: s.stats.editCalls + (edit ? 1 : 0),
  };
  if (edit) stats.firstEditAt ??= at;
  return { ...s, stats };
}

const primary = (session: SessionRef) => session.parentID === undefined;

const byConductor = (of: { session: SessionRef; agent: string }) =>
  primary(of.session) && of.agent === AGENT.conductor;
