import { expect, test } from "bun:test";
import { createFakeHost } from "./fake";
import { scopeHost } from "./scope";
import { AGENT, type Release } from "./types";

const session = { id: "s1" };

test("a registration resolves to nothing, and its release is deferred", async () => {
  const { host, driver } = createFakeHost();
  const deferred: Release[] = [];
  const scoped = scopeHost(host, (release) => deferred.push(release));

  const registered = await scoped.onIdle(async () => {});

  expect(registered).toBeUndefined();
  expect(driver.live().onIdle).toBe(1);
  expect(deferred).toHaveLength(1);

  for (const release of deferred) await release();

  expect(driver.live().onIdle).toBe(0);
});

test("a registration that lands after the plugin stopped is released at once", async () => {
  const { host, driver } = createFakeHost();
  const scoped = scopeHost(host, () => {
    throw new Error("OMH has stopped");
  });

  await expect(scoped.onIdle(async () => {})).rejects.toThrow("OMH has stopped");
  expect(driver.live().onIdle).toBe(0);
});

test("a registration the host refuses defers nothing", async () => {
  const { host } = createFakeHost();
  const deferred: Release[] = [];
  const scoped = scopeHost(host, (release) => deferred.push(release));
  await scoped.registerAgent({ id: AGENT.critic, mode: "subagent" });

  await expect(scoped.registerAgent({ id: AGENT.critic, mode: "subagent" })).rejects.toThrow(
    "already registered"
  );
  expect(deferred).toHaveLength(1);
});

test("every other call reaches the host as it is", async () => {
  const { host, driver } = createFakeHost({ exec: () => ({ exitCode: 2, output: "red" }) });
  const scoped = scopeHost(host, () => {});
  driver.setOpenQuestion(session, true);

  await scoped.postNotice(session, "OMH ✓");
  const result = await scoped.exec("bun test", {
    cwd: "/repo",
    timeoutMs: 1_000,
    signal: new AbortController().signal,
  });

  expect(driver.calls.map((call) => call.method)).toEqual(["postNotice", "exec"]);
  expect(result).toMatchObject({ exitCode: 2, output: "red" });
  expect(await scoped.hasOpenQuestion(session)).toBe(true);
});
