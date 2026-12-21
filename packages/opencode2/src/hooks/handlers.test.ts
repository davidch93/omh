import { expect, test } from "bun:test";
import { shellOutput, stubHost, stubSession, toolAfter, toolBefore } from "../testing";

const sessions = [stubSession("ses_1", { agent: "plan" })];

test("every inbound hook leaves one debug line", async () => {
  const { stub, host, lines } = stubHost({ sessions });
  await host.onUserPrompt(async () => {});
  await host.onToolBefore(async () => undefined);
  await host.onToolAfter(async () => {});
  await host.onIdle(async () => {});
  await host.onContext((req) => req);
  await host.onCompaction(async () => {});
  await host.onUsage(async () => {});
  await stub.fire("session:prompt", { sessionID: "ses_1", messageID: "m", prompt: { text: "x" } });
  await stub.fire("tool:execute.before", toolBefore({ command: "ls" }));
  await stub.fire("tool:execute.after", toolAfter(shellOutput(0, "", 0)));
  await stub.fire("session:experimental.idle", { sessionID: "ses_1", background: [] });
  await stub.fire("session:context", { sessionID: "ses_1", messages: [], tools: {} });
  await stub.fire("session:compaction", { sessionID: "ses_1" });
  stub.emit({
    type: "session.usage.updated",
    data: {
      sessionID: "ses_1",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    },
  });
  await stub.settle();
  expect(lines.map((line) => line.event)).toEqual([
    "prompt",
    "tool.before",
    "tool.after",
    "idle",
    "context",
    "compaction",
    "usage",
  ]);
});

test("each host hook is registered once, however many handlers, and released with the last", async () => {
  const { stub, host } = stubHost({ sessions });
  const releases = await Promise.all([
    host.onToolBefore(async () => undefined),
    host.onToolBefore(async () => undefined),
    host.onIdle(async () => {}),
    host.onUsage(async () => {}),
  ]);
  expect(stub.live()).toEqual({
    "tool:execute.before": 1,
    "shell:create.before": 1,
    "session:experimental.idle": 1,
    events: 1,
  });
  for (const release of releases) await release();
  expect(stub.live()).toEqual({});
});

test("a held handler keeps its hook while another is released", async () => {
  const { stub, host } = stubHost({ sessions });
  const seen: string[] = [];
  const first = await host.onUserPrompt(async () => {
    seen.push("first");
  });
  await host.onUserPrompt(async () => {
    seen.push("second");
  });
  await first();
  await stub.fire("session:prompt", { sessionID: "ses_1", messageID: "m", prompt: { text: "x" } });
  expect(seen).toEqual(["second"]);
  expect(stub.live()).toEqual({ "session:prompt": 1 });
});
