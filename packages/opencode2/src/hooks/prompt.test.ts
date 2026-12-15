import { describe, expect, test } from "bun:test";
import type { UserPrompt } from "@omh/core";
import { hostAgent, logged, stubHost, stubSession } from "../testing";

const tokens = { input: 100, output: 20, reasoning: 5, cache: { read: 300, write: 40 } };
const sessions = [
  stubSession("ses_1", { agent: "plan", cost: 0.25, tokens }),
  stubSession("ses_2"),
];

describe("prompts", () => {
  test("carry the message id, the text, the session's agent and what it has spent", async () => {
    const { stub, host } = stubHost({ sessions });
    const seen: UserPrompt[] = [];
    await host.onUserPrompt(async (prompt) => {
      seen.push(prompt);
    });
    await stub.fire("session:prompt", {
      sessionID: "ses_1",
      messageID: "msg_9",
      prompt: { text: "Fix it" },
      delivery: "queue",
    });
    expect(seen).toEqual([
      {
        id: "msg_9",
        session: { id: "ses_1" },
        text: "Fix it",
        agent: "plan",
        spent: { input: 140, cacheRead: 300, output: 25, usd: 0.25 },
      },
    ]);
    expect(stub.callsOf("session.get")).toHaveLength(1);
  });

  test("a session with no agent runs the host's default, else build", async () => {
    const agents = [hostAgent("conductor"), hostAgent("build")];
    for (const [init, expected] of [
      [{ sessions, agents }, "conductor"],
      [{ sessions }, "build"],
    ] as const) {
      const { stub, host } = stubHost(init);
      const seen: string[] = [];
      await host.onUserPrompt(async (prompt) => {
        seen.push(prompt.agent);
      });
      await stub.fire("session:prompt", {
        sessionID: "ses_2",
        messageID: "m",
        prompt: { text: "x" },
      });
      expect(seen).toEqual([expected]);
    }
  });

  test("a handler that throws is logged, and the next one still runs", async () => {
    const { stub, host, lines } = stubHost({ sessions });
    const seen: string[] = [];
    await host.onUserPrompt(async () => {
      throw new Error("boom");
    });
    await host.onUserPrompt(async (prompt) => {
      seen.push(prompt.text);
    });
    await stub.fire("session:prompt", {
      sessionID: "ses_1",
      messageID: "m",
      prompt: { text: "x" },
    });
    expect(seen).toEqual(["x"]);
    expect(logged(lines, "error").map((line) => line.fields?.hook)).toEqual(["onUserPrompt"]);
  });
});
