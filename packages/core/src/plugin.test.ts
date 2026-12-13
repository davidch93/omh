import { expect, test } from "bun:test";
import { AGENT, type Answer } from "./host/types";
import { start } from "./plugin";
import type { Cleanup, ModuleContext, OmhModule } from "./runtime/module";
import { createFakeHost } from "./testing";

const fakeHost = () => createFakeHost().host;

function recorder() {
  const log: string[] = [];
  const mod = (name: string, cleanup?: Cleanup): OmhModule => ({
    name,
    register: (ctx) => {
      log.push(`register ${name}`);
      ctx.defer(
        cleanup ??
          (() => {
            log.push(`cleanup ${name}`);
          })
      );
    },
  });
  return { log, mod };
}

test("each start registers every module once, and stop releases them in reverse order", async () => {
  const { log, mod } = recorder();
  const modules = [mod("a"), mod("b")];

  await (await start(fakeHost(), modules))();
  await (await start(fakeHost(), modules))();

  expect(log).toEqual([
    "register a",
    "register b",
    "cleanup b",
    "cleanup a",
    "register a",
    "register b",
    "cleanup b",
    "cleanup a",
  ]);
});

test("an async register finishes before the next module registers", async () => {
  const { log, mod } = recorder();
  const slow: OmhModule = {
    name: "slow",
    register: async (ctx) => {
      await Promise.resolve();
      log.push("register slow");
      ctx.defer(() => {
        log.push("cleanup slow");
      });
    },
  };

  await (await start(fakeHost(), [slow, mod("b")]))();

  expect(log).toEqual(["register slow", "register b", "cleanup b", "cleanup slow"]);
});

test("a second stop() does nothing", async () => {
  const { log, mod } = recorder();
  const stop = await start(fakeHost(), [mod("a")]);

  await stop();
  await stop();

  expect(log).toEqual(["register a", "cleanup a"]);
});

test("stop() aborts the signal before any cleanup runs", async () => {
  const seen: boolean[] = [];
  const stop = await start(fakeHost(), [
    {
      name: "watcher",
      register: ({ signal, defer }) => {
        seen.push(signal.aborted);
        defer(() => {
          seen.push(signal.aborted);
        });
      },
    },
  ]);

  await stop();

  expect(seen).toEqual([false, true]);
});

test("stop() closes a question that an onToolBefore handler is waiting on", async () => {
  const { host, driver } = createFakeHost({ ask: () => new Promise(() => {}) });
  const answers: Answer[] = [];
  const guard: OmhModule = {
    name: "guard",
    register: ({ host: scoped }) =>
      scoped.onToolBefore(async (call, signal) => {
        const question = { text: "Push unverified?", options: [{ id: "yes", label: "Push" }] };
        answers.push(await scoped.ask(call.session, question, { signal }));
      }),
  };
  const stop = await start(host, [guard]);
  const session = { id: "s1" };

  const pending = driver.emitToolBefore({
    id: "m1/c1",
    session,
    tool: "shell",
    kind: "shell",
    command: "git push",
    cwd: "/repo",
  });
  await stop();
  await pending;

  expect(answers).toEqual([{ kind: "dismissed" }]);
  expect(await host.hasOpenQuestion(session)).toBe(false);
});

test("a module that fails halfway releases what it deferred, and the modules before it", async () => {
  const { log, mod } = recorder();
  const broken: OmhModule = {
    name: "broken",
    register: (ctx) => {
      ctx.defer(() => {
        log.push("cleanup broken's first hook");
      });
      throw new Error("boom");
    },
  };

  const started = start(fakeHost(), [mod("a"), broken, mod("c")]);

  await expect(started).rejects.toThrow('OMH module "broken" failed to register');
  expect(log).toEqual(["register a", "cleanup broken's first hook", "cleanup a"]);
});

test("a failed start whose release also fails reports the register failure first", async () => {
  const broken: OmhModule = {
    name: "broken",
    register: ({ defer }) => {
      defer(() => {
        throw new Error("cleanup failed");
      });
      throw new Error("boom");
    },
  };

  const error = await start(fakeHost(), [broken]).catch((failure: unknown) => failure);

  expect(error).toBeInstanceOf(AggregateError);
  expect((error as AggregateError).errors.map((failure: Error) => failure.message)).toEqual([
    'OMH module "broken" failed to register',
    "OMH cleanup failed",
  ]);
});

test("a failing cleanup does not skip the others, and stop() reports every failure", async () => {
  const { log, mod } = recorder();
  const stop = await start(fakeHost(), [
    mod("a"),
    mod("b", () => {
      throw new Error("b failed");
    }),
  ]);

  const error = await stop().catch((failure: unknown) => failure);

  expect(error).toBeInstanceOf(AggregateError);
  expect((error as AggregateError).errors).toEqual([new Error("b failed")]);
  expect(log).toEqual(["register a", "register b", "cleanup a"]);
});

test("a stop() from inside an abort listener does nothing", async () => {
  const { log, mod } = recorder();
  let stop = async () => {};
  stop = await start(fakeHost(), [
    mod("a"),
    {
      name: "eager",
      register: ({ signal }) => {
        signal.addEventListener("abort", () => void stop());
      },
    },
  ]);

  await stop();

  expect(log).toEqual(["register a", "cleanup a"]);
});

test("a second stop() after a failed cleanup resolves", async () => {
  const stop = await start(fakeHost(), [
    {
      name: "broken",
      register: ({ defer }) => {
        defer(() => {
          throw new Error("cleanup failed");
        });
      },
    },
  ]);

  await expect(stop()).rejects.toBeInstanceOf(AggregateError);
  await expect(stop()).resolves.toBeUndefined();
});

test("deferring after stop() is refused, so nothing is left unreleased", async () => {
  let ctx: ModuleContext | undefined;
  const stop = await start(fakeHost(), [
    {
      name: "late",
      register: (context) => {
        ctx = context;
      },
    },
  ]);

  await stop();

  expect(() => ctx?.defer(() => undefined)).toThrow("OMH has stopped");
});

test("start, stop, then start again leaves exactly one live registration of each kind", async () => {
  const everything: OmhModule = {
    name: "everything",
    register: async ({ host }) => {
      await host.onUserPrompt(async () => {});
      await host.onToolBefore(async () => {});
      await host.onToolAfter(async () => {});
      await host.onIdle(async () => {});
      await host.onContext((request) => request);
      await host.onCompaction(async () => {});
      await host.onUsage(async () => {});
      await host.registerCommand(
        { name: "map", description: "Draw the quest graph" },
        async () => "the graph"
      );
      await host.registerAgent({ id: AGENT.conductor, mode: "primary" });
      await host.transformAgent(AGENT.explore, (agent) => agent);
    },
  };
  const { host, driver } = createFakeHost();

  await (await start(host, [everything]))();
  expect(Object.values(driver.live())).toEqual(Array(10).fill(0));

  await start(host, [everything]);

  expect(driver.live()).toEqual({
    onUserPrompt: 1,
    onToolBefore: 1,
    onToolAfter: 1,
    onIdle: 1,
    onContext: 1,
    onCompaction: 1,
    onUsage: 1,
    registerCommand: 1,
    registerAgent: 1,
    transformAgent: 1,
  });
});

test("a registration the host refuses fails the start, which releases what was held", async () => {
  const { host, driver } = createFakeHost();
  const twice: OmhModule = {
    name: "twice",
    register: async ({ host }) => {
      await host.onIdle(async () => {});
      await host.registerAgent({ id: AGENT.critic, mode: "subagent" });
      await host.registerAgent({ id: AGENT.critic, mode: "subagent" });
    },
  };

  await expect(start(host, [twice])).rejects.toThrow('OMH module "twice" failed to register');
  expect(driver.live()).toMatchObject({ onIdle: 0, registerAgent: 0 });
});
