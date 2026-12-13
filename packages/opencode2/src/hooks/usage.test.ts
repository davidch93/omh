import { describe, expect, test } from "bun:test";
import type { UsageUpdate } from "@omh/core";
import { stubHost, stubSession } from "../testing";

const sessions = [
  stubSession("ses_1", { agent: "plan" }),
  stubSession("ses_2"),
  stubSession("ses_away", { location: { directory: "/elsewhere" } }),
];

describe("usage", () => {
  const usage = (sessionID: string, input: number) => ({
    type: "session.usage.updated",
    data: {
      sessionID,
      cost: 0.25,
      tokens: { input, output: 20, reasoning: 5, cache: { read: 300, write: 40 } },
    },
  });

  test("counts written cache as input and reasoning as output, in the stream's order", async () => {
    const { stub, host } = stubHost({ sessions });
    const seen: UsageUpdate[] = [];
    await host.onUsage(async (update) => {
      seen.push(update);
    });
    stub.emit(usage("ses_1", 100));
    stub.emit(usage("ses_1", 200));
    await stub.settle();
    expect(seen).toEqual([
      { session: { id: "ses_1" }, input: 140, cacheRead: 300, output: 25, usd: 0.25 },
      { session: { id: "ses_1" }, input: 240, cacheRead: 300, output: 25, usd: 0.25 },
    ]);
  });

  test("read a session's parent once, since it never changes", async () => {
    const { stub, host } = stubHost({ sessions });
    await host.onUsage(async () => {});
    await host.onContext((req) => req);
    stub.emit(usage("ses_1", 100));
    stub.emit(usage("ses_1", 200));
    await stub.settle();
    await stub.fire("session:context", { sessionID: "ses_1", messages: [], tools: {} });
    expect(stub.callsOf("session.get")).toHaveLength(1);
  });

  test("only the sessions of this location count", async () => {
    const { stub, host } = stubHost({ sessions });
    const seen: string[] = [];
    await host.onUsage(async (update) => {
      seen.push(update.session.id);
    });
    stub.emit(usage("ses_away", 1));
    stub.emit(usage("ses_2", 1));
    await stub.settle();
    expect(seen).toEqual(["ses_2"]);
  });

  test("a session that moves is asked again where it runs", async () => {
    const { stub, host } = stubHost({ sessions });
    const seen: string[] = [];
    await host.onUsage(async (update) => {
      seen.push(update.session.id);
    });
    stub.emit(usage("ses_away", 1));
    await stub.settle();
    stub.sessions.set("ses_away", stubSession("ses_away"));
    stub.emit({ type: "session.moved", data: { sessionID: "ses_away" } });
    stub.emit(usage("ses_away", 2));
    await stub.settle();
    expect(seen).toEqual(["ses_away"]);
  });
});
