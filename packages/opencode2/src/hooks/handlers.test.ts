import { expect, test } from "bun:test";
import {
  interruptedEvent,
  shellOutput,
  stubHost,
  stubSession,
  toolAfter,
  toolBefore,
  usageEvent,
} from "../testing";

const sessions = [stubSession("ses_1", { agent: "plan" })];

test("every inbound hook leaves one debug line", async () => {
  // Its prompt never reaches the inbox, and the stop waits for that no longer than `wait`.
  const { stub, host, lines } = stubHost({ sessions }, { wait: async () => {} });
  await host.onUserPrompt(async () => {});
  await host.onToolBefore(async () => undefined);
  await host.onToolAfter(async () => {});
  await host.onIdle(async () => {});
  await host.onRunEnd(async () => {});
  await host.onUsage(async () => {});
  await stub.fire("session:prompt", { sessionID: "ses_1", messageID: "m", prompt: { text: "x" } });
  await stub.fire("tool:execute.before", toolBefore({ command: "ls" }));
  await stub.fire("tool:execute.after", toolAfter(shellOutput(0, "", 0)));
  await stub.fire("session:experimental.idle", { sessionID: "ses_1", background: [] });
  stub.emit(interruptedEvent("ses_1"));
  stub.emit(usageEvent("ses_1"));
  await stub.settle();
  expect(lines.map((line) => line.event)).toEqual([
    "prompt",
    "tool.before",
    "tool.after",
    "idle",
    "run.end",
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
    "permission:evaluate": 1,
    "shell:create.before": 1,
    "session:experimental.idle": 1,
    events: 1,
  });
  for (const release of releases) await release();
  expect(stub.live()).toEqual({});
});
