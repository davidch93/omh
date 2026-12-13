import { expect, test } from "bun:test";
import { createFakeHost } from "./fake";
import { scopeHost } from "./scope";
import { AGENT, type Answer, type Release, type ToolCall } from "./types";

const session = { id: "s1" };
const running = () => new AbortController().signal;
const question = { text: "Push unverified?", options: [{ id: "yes", label: "Push" }] };
const push: ToolCall = {
  id: "m1/c1",
  session,
  tool: "shell",
  agent: AGENT.conductor,
  kind: "shell",
  command: "git push",
  cwd: "/repo",
  background: false,
};

test("a registration resolves to nothing, and its release is deferred", async () => {
  const { host, driver } = createFakeHost();
  const deferred: Release[] = [];
  const scoped = scopeHost(host, (release) => deferred.push(release), running());

  const registered = await scoped.onIdle(async () => {});

  expect(registered).toBeUndefined();
  expect(driver.live().onIdle).toBe(1);
  expect(deferred).toHaveLength(1);

  for (const release of deferred) await release();

  expect(driver.live().onIdle).toBe(0);
});

test("a registration that lands after the plugin stopped is released at once", async () => {
  const { host, driver } = createFakeHost();
  const scoped = scopeHost(
    host,
    () => {
      throw new Error("OMH has stopped");
    },
    AbortSignal.abort()
  );

  await expect(scoped.onIdle(async () => {})).rejects.toThrow("OMH has stopped");
  expect(driver.live().onIdle).toBe(0);
});

test("a registration the host refuses defers nothing", async () => {
  const { host } = createFakeHost();
  const deferred: Release[] = [];
  const scoped = scopeHost(host, (release) => deferred.push(release), running());
  await scoped.registerAgent({ id: AGENT.critic, mode: "internal" });

  await expect(scoped.registerAgent({ id: AGENT.critic, mode: "internal" })).rejects.toThrow(
    "already registered"
  );
  expect(deferred).toHaveLength(1);
});

test("every other call reaches the host as it is", async () => {
  const { host, driver } = createFakeHost({ exec: () => ({ exitCode: 2, output: "red" }) });
  const scoped = scopeHost(host, () => {}, running());
  driver.setOpenQuestion(session, true);

  await scoped.postNotice(session, { label: "OMH ✓", text: "The check passed." });
  const result = await scoped.exec("bun test", {
    cwd: "/repo",
    timeoutMs: 1_000,
    signal: new AbortController().signal,
  });

  expect(driver.calls.map((call) => call.method)).toEqual(["postNotice", "exec"]);
  expect(result).toMatchObject({ exitCode: 2, output: "red" });
  expect(await scoped.hasOpenQuestion(session)).toBe(true);
});

test.each(["the host drops the call", "the plugin stops"])(
  "a tool handler's signal aborts when %s, so a pending ask closes",
  async (cause) => {
    const { host, driver } = createFakeHost({ ask: () => new Promise(() => {}) });
    const [dropped, stop] = [new AbortController(), new AbortController()];
    const scoped = scopeHost(host, () => {}, stop.signal);
    const answers: Answer[] = [];
    await scoped.onToolBefore(async (call, signal) => {
      answers.push(await scoped.ask(call.session, question, { signal }));
    });

    const pending = driver.emitToolBefore(push, dropped.signal);
    expect(await host.hasOpenQuestion(session)).toBe(true);
    (cause === "the plugin stops" ? stop : dropped).abort();
    await pending;

    expect(answers).toEqual([{ kind: "dismissed" }]);
    expect(await host.hasOpenQuestion(session)).toBe(false);
  }
);

test.each(["the user interrupts", "the plugin stops"])(
  "an idle handler's signal aborts when %s, so a pending ask closes",
  async (cause) => {
    const { host, driver } = createFakeHost({ ask: () => new Promise(() => {}) });
    const [interrupted, stop] = [new AbortController(), new AbortController()];
    const scoped = scopeHost(host, () => {}, stop.signal);
    const answers: Answer[] = [];
    await scoped.onIdle(async (idle, signal) => {
      answers.push(await scoped.ask(idle.session, question, { signal }));
    });

    const pending = driver.emitIdle(
      { session, agent: AGENT.conductor, reply: "Done.", background: { reports: 0, shells: 0 } },
      interrupted.signal
    );
    expect(await host.hasOpenQuestion(session)).toBe(true);
    (cause === "the plugin stops" ? stop : interrupted).abort();
    await pending;

    expect(answers).toEqual([{ kind: "dismissed" }]);
    expect(await host.hasOpenQuestion(session)).toBe(false);
  }
);

test("a tool handler's change reaches the host", async () => {
  const { host, driver } = createFakeHost();
  const scoped = scopeHost(host, () => {}, running());
  await scoped.onToolBefore(async () => ({ timeoutMs: 600_000 }));

  expect(await driver.emitToolBefore(push)).toEqual({ kind: "allowed", timeoutMs: 600_000 });
});
