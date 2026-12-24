import { describe, expect, test } from "bun:test";
import { hostAgent, logged, stubHost, stubSession } from "../testing";

describe("the agent at the top of a session's chain", () => {
  const sessions = () => [
    stubSession("ses_top", { agent: "conductor" }),
    stubSession("ses_mine", { agent: "mine", parentID: "ses_top" }),
    stubSession("ses_deeper", { agent: "general", parentID: "ses_mine" }),
  ];
  const mine = { id: "ses_mine", parentID: "ses_top" };
  const deeper = { id: "ses_deeper", parentID: "ses_mine" };

  test("is the same however deep the session is, and a top session's own", async () => {
    const { host } = stubHost({ sessions: sessions() });
    for (const session of [{ id: "ses_top" }, mine, deeper]) {
      expect(await host.topAgent(session)).toBe("conductor");
    }
  });

  test("is the one it runs at that moment, though a chain is read once", async () => {
    const { stub, host } = stubHost({ sessions: sessions() });
    await host.topAgent(deeper);
    const read = stub.callsOf("session.get").length;
    stub.sessions.set("ses_top", stubSession("ses_top", { agent: "build" }));

    expect(await host.topAgent(deeper)).toBe("build");
    expect(stub.callsOf("session.get").slice(read)).toEqual([{ sessionID: "ses_top" }]);
  });

  test("is the host's default of the folder that the top session is in, when it chose none", async () => {
    const location = { directory: "/repo/worktree" };
    const { stub, host } = stubHost({
      agents: [hostAgent("conductor"), hostAgent("build")],
      sessions: [stubSession("ses_top", { location }), ...sessions().slice(1)],
    });

    expect(await host.topAgent(mine)).toBe("conductor");
    expect(stub.callsOf("agent.list")).toEqual([{ location }]);
  });

  test("is unknown, and logged, when the host no longer has a session of the chain", async () => {
    const { host, lines } = stubHost({ sessions: sessions().slice(1) });

    expect(await host.topAgent(deeper)).toBeUndefined();
    expect(logged(lines, "error").map((line) => line.fields?.hook)).toEqual(["topAgent"]);
  });
});
