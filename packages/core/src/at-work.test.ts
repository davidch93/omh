import { describe, expect, test } from "bun:test";
import { type AtWork, createAtWork } from "./at-work";
import { AGENT, type Idle, type ToolCall, type ToolResult } from "./host/types";
import { configOf } from "./testing";

let ids = 0;
/** A shell call by the Conductor in `s1`, the only one of its step unless `overrides` names one. */
function call(overrides: Partial<ToolCall> = {}): ToolCall {
  const id = `c${ids++}`;
  const base = { id, step: `step of ${id}`, session: { id: "s1" }, tool: "shell" };
  const line = { kind: "shell", command: "make", cwd: "/repo", agent: AGENT.conductor };
  return { ...base, ...line, ...overrides } as ToolCall;
}
const EXITED: ToolResult = { exitCode: 0, output: "", failed: false, ms: 80, pipefail: false };
const LEFT_RUNNING: ToolResult = { ...EXITED, exitCode: null };
const INTERRUPTED: ToolResult = { ...LEFT_RUNNING, failed: true, ms: null };
const stop = (shells = 0, id = "s1", agent: string = AGENT.conductor): Idle => ({
  session: { id },
  agent,
  background: { reports: 0, shells },
});
const watched = (options = {}) => createAtWork(configOf(options));
/** Whether a run that starts and ends now has anything beside it. */
const busy = (atWork: AtWork) => atWork.watch()();

describe("a run of the check", () => {
  test("has nothing beside it alone, after a call that has ended, or by its own call", () => {
    const atWork = watched();
    expect(busy(atWork)).toBe(false);
    const [before, own] = [call({ step: "m1" }), call({ step: "m1" })];
    atWork.start(before);
    atWork.end(before, EXITED);
    atWork.start(own);
    expect(atWork.watch(own)()).toBe(false);
  });

  test("has a call beside it that started first, that came and went, or that starts once it has ended", () => {
    const atWork = watched();
    const other = call();
    atWork.start(other);
    const first = atWork.watch();
    atWork.end(other, EXITED);
    expect(first()).toBe(true);

    const second = atWork.watch();
    expect(second()).toBe(false);
    const within = call();
    atWork.start(within);
    atWork.end(within, EXITED);
    expect(second()).toBe(true);
  });

  test("has another session's call beside it, and not one that only reads, asks the user or makes other calls", () => {
    const atWork = watched();
    const session = { id: "s2" };
    for (const reads of [
      call({ kind: "read", tool: "grep" }),
      call({ kind: "question", tool: "question" }),
      call({ kind: "delegate", tool: "execute" }),
      call({ session, agent: AGENT.explore }),
      call({ session, agent: AGENT.critic }),
      call({ session, agent: AGENT.critic, kind: "other", tool: "submit" }),
    ]) {
      const run = atWork.watch();
      atWork.start(reads);
      expect([run(), busy(atWork)]).toEqual([false, false]);
      atWork.end(reads, LEFT_RUNNING);
      expect(busy(atWork)).toBe(false);
    }
    atWork.stopped(stop(1, "s2", AGENT.explore));
    expect(busy(atWork)).toBe(false);
    for (const kind of ["shell", "edit", "session", "schedule", "other"] as const) {
      const works = call({ session, agent: "build", kind });
      atWork.start(works);
      expect(busy(atWork)).toBe(true);
      atWork.end(works, EXITED);
      expect(busy(atWork)).toBe(false);
    }
  });

  test("has a call by the user's own `critic` beside it, with OMH's off", () => {
    const atWork = watched({ flags: { critic: false } });
    atWork.start(call({ session: { id: "s2" }, agent: AGENT.critic }));
    expect(busy(atWork)).toBe(true);
  });
});

describe("a call with no end that a hook tells of", () => {
  test("in the background is at work until a stop of its session lists no shell", () => {
    const atWork = watched();
    const codegen = call();
    atWork.start(codegen);
    atWork.end(codegen, LEFT_RUNNING);
    atWork.start(call());
    atWork.stopped(stop(1));
    expect(busy(atWork)).toBe(true);
    atWork.stopped(stop(0, "s2"));
    expect(busy(atWork)).toBe(true);
    atWork.stopped(stop(0));
    expect(busy(atWork)).toBe(false);
  });

  test("in the background from before OMH started is known once its result comes, or from the next stop", () => {
    const [byResult, byStop] = [watched(), watched()];
    byResult.end(call(), LEFT_RUNNING);
    byStop.stopped(stop(1));
    expect([busy(byResult), busy(byStop)]).toEqual([true, true]);
  });

  test("that the user interrupted is over", () => {
    const atWork = watched();
    const interrupted = call();
    atWork.start(interrupted);
    atWork.end(interrupted, INTERRUPTED);
    expect(busy(atWork)).toBe(false);
  });

  test("that the user refused is over with its session's run, and no other's, but a shell there is not", () => {
    const atWork = watched();
    const session = { id: "s2" };
    atWork.start(call({ session }));
    atWork.ended("s1");
    expect(busy(atWork)).toBe(true);
    atWork.ended("s2");
    expect(busy(atWork)).toBe(false);

    atWork.end(call({ session }), LEFT_RUNNING);
    atWork.ended("s2");
    expect(busy(atWork)).toBe(true);
  });

  test("that never ran is over at its session's next step or stop, and no other's", () => {
    const atWork = watched();
    const session = { id: "s2" };
    atWork.start(call({ step: "m1" }));
    const beside = call({ step: "m1" });
    atWork.start(beside);
    atWork.end(beside, EXITED);
    const elsewhere = call({ session });
    atWork.start(elsewhere);
    atWork.end(elsewhere, EXITED);
    expect(busy(atWork)).toBe(true);

    const next = call({ step: "m2" });
    atWork.start(next);
    expect(atWork.watch(next)()).toBe(false);
    atWork.stopped(stop(0, "s2"));
    expect(busy(atWork)).toBe(true);
    atWork.stopped(stop());
    expect(busy(atWork)).toBe(false);
  });
});
