import { describe, expect, test } from "bun:test";
import { AGENT, type HelperResult, type UsageUpdate } from "@omh/core";
import { z } from "zod";
import { logged, type StubSession, stubHost, stubSession, usageEvent } from "../testing";
import { criticSpent } from "./critic-spent";

const PARENT = "ses_parent";

/** The adapter with the session that reviews are for, and core listening for usage, as its meter does. */
async function adapter(parent: Partial<StubSession> = {}) {
  const { stub, host, lines } = stubHost({ sessions: [stubSession(PARENT, parent)] });
  const seen: UsageUpdate[] = [];
  await host.onUsage(async (update) => {
    seen.push(update);
  });
  const metadata = () => stub.sessions.get(PARENT)?.metadata;
  const spent = () => criticSpent(PARENT, metadata());
  let reviews = 0;
  /** Reports the running total of a session, in dollars. */
  const report = async (session: string, cost: number) => {
    stub.emit(usageEvent(session, { cost }));
    await stub.settle();
  };
  /**
   * A review whose requests report these totals, and which then submits, or ends without one. `during`
   * is the amount after each of them.
   */
  const review = async (totals: number[], end: "submit" | "fail" = "submit") => {
    const helper = `ses_helper${++reviews}`;
    const during: (number | undefined)[] = [];
    stub.onPrompt = async () => {
      for (const total of totals) {
        await report(helper, total);
        during.push(spent());
      }
      if (end === "submit") await stub.tools()[0]?.execute({}, { sessionID: helper });
      else stub.emit({ type: "session.execution.succeeded", data: { sessionID: helper } });
    };
    const result: HelperResult<unknown> = await host.createHelper({
      parent: { id: PARENT },
      agent: AGENT.critic,
      prompt: "Review the diff.",
      model: "anthropic/claude-haiku-5-5",
      permissions: { edit: "deny", shell: "deny" },
      submit: { description: "Your verdict.", schema: z.object({}), maxInvalid: 1 },
      timeoutMs: 60_000,
      signal: new AbortController().signal,
    });
    return { helper, kind: result.kind, during };
  };
  return { stub, lines, seen, report, review, metadata, spent };
}

describe("what the Critic has spent in a session", () => {
  test("grows with each request of a review, and with the next review", async () => {
    const { review, spent } = await adapter();
    expect((await review([0.02, 0.05])).during).toEqual([0.02, 0.05]);
    await review([0.01]);
    expect(spent()).toBeCloseTo(0.06);
  });

  test("counts a review that fails too, and the report that follows its removal", async () => {
    const { report, review, spent } = await adapter();
    const { helper, kind } = await review([0.02], "fail");
    expect(kind).toBe("failed");
    await report(helper, 0.05);
    expect(spent()).toBeCloseTo(0.05);
  });

  test("takes no report twice, nor one that comes late", async () => {
    const { stub, review, spent } = await adapter();
    await review([0.02, 0.05, 0.05, 0.02]);
    expect(spent()).toBeCloseTo(0.05);
    expect(stub.callsOf("session.update")).toHaveLength(2);
  });

  test("leaves out a Scout's cost and the session's own, which OpenCode's `$` has", async () => {
    const { stub, report, seen } = await adapter();
    stub.sessions.set("ses_scout", stubSession("ses_scout", { parentID: PARENT }));
    await report("ses_scout", 0.03);
    await report(PARENT, 0.04);
    expect(seen).toHaveLength(2);
    expect(stub.callsOf("session.update")).toEqual([]);
  });

  test("is written nowhere at a cost of 0", async () => {
    const { stub, review, metadata } = await adapter();
    await review([0, 0]);
    expect(stub.callsOf("session.update")).toEqual([]);
    expect(metadata()).toBeUndefined();
  });

  test("leaves what others keep in the metadata, and doesn't mark the session as a helper's", async () => {
    const { review, metadata } = await adapter({ metadata: { theirs: { a: 1 }, omh: { b: 2 } } });
    await review([0.02]);
    expect(metadata()).toEqual({
      theirs: { a: 1 },
      omh: { b: 2, critic: { session: PARENT, usd: 0.02 } },
    });
  });

  test("starts afresh in a fork, and over an entry that can't be read", async () => {
    for (const critic of [{ session: "ses_origin", usd: 1 }, { session: PARENT, usd: "1" }, 1]) {
      const { review, spent } = await adapter({ metadata: { omh: { critic } } });
      await review([0.02]);
      expect(spent()).toBe(0.02);
    }
  });

  test("makes up for a write that failed, which is logged and costs the meter and the review nothing", async () => {
    const { stub, lines, review, seen, spent } = await adapter();
    const { session } = stub.context;
    const update = session.update;
    Object.assign(session, {
      update: async () => {
        Object.assign(session, { update });
        throw new Error("the host is busy");
      },
    });
    const { kind } = await review([0.02, 0.05]);
    expect(kind).toBe("submitted");
    expect(logged(lines, "error").map(({ fields }) => fields?.hook)).toEqual(["usage"]);
    expect(seen.map(({ usd }) => usd)).toEqual([0.02, 0.05]);
    expect(spent()).toBeCloseTo(0.05);
  });
});

test("the amount is the session's own, and above 0", () => {
  const entry = (critic: unknown) => ({ omh: { critic } });
  expect(criticSpent("ses_1", entry({ session: "ses_1", usd: 0.5 }))).toBe(0.5);
  for (const metadata of [
    undefined,
    {},
    { omh: { parentID: "ses_1" } },
    entry({ session: "ses_2", usd: 0.5 }),
    entry({ session: "ses_1", usd: 0 }),
    entry({ session: "ses_1" }),
  ]) {
    expect(criticSpent("ses_1", metadata)).toBeUndefined();
  }
});
