import { expect, test } from "bun:test";
import { AGENT } from "./host/types";
import { start } from "./plugin";
import type { Cleanup, ModuleContext, OmhModule } from "./runtime/module";
import { createFakeHost, gitRepo, tempDir } from "./testing";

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
  await using repo = await gitRepo();
  const { log, mod } = recorder();
  const modules = [mod("a"), mod("b")];

  await (await start(fakeHost(), { directory: repo.path }, modules))();
  await (await start(fakeHost(), { directory: repo.path }, modules))();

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
  await using repo = await gitRepo();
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

  await (await start(fakeHost(), { directory: repo.path }, [slow, mod("b")]))();

  expect(log).toEqual(["register slow", "register b", "cleanup b", "cleanup slow"]);
});

test("a second stop() does nothing", async () => {
  await using repo = await gitRepo();
  const { log, mod } = recorder();
  const stop = await start(fakeHost(), { directory: repo.path }, [mod("a")]);

  await stop();
  await stop();

  expect(log).toEqual(["register a", "cleanup a"]);
});

test("stop() aborts the signal before any cleanup runs", async () => {
  await using repo = await gitRepo();
  const seen: boolean[] = [];
  const stop = await start(fakeHost(), { directory: repo.path }, [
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

test("stop() also aborts the signal each onToolBefore handler got", async () => {
  await using repo = await gitRepo();
  const { host, driver } = createFakeHost();
  const signals: AbortSignal[] = [];
  const aborted = () => signals.map((signal) => signal.aborted);
  const stop = await start(host, { directory: repo.path }, [
    {
      name: "hook",
      register: ({ host }) =>
        host.onToolBefore(async (_, signal) => {
          signals.push(signal);
        }),
    },
  ]);
  await driver.emitToolBefore({
    id: "m1/c1",
    session: { id: "s1" },
    tool: "web",
    agent: AGENT.conductor,
    kind: "other",
  });
  expect(aborted()).toEqual([false]);

  await stop();

  expect(aborted()).toEqual([true]);
});

test("a module that fails halfway releases what it deferred, and the modules before it", async () => {
  await using repo = await gitRepo();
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

  const started = start(fakeHost(), { directory: repo.path }, [mod("a"), broken, mod("c")]);

  await expect(started).rejects.toThrow('OMH module "broken" failed to register');
  expect(log).toEqual(["register a", "cleanup broken's first hook", "cleanup a"]);
});

test("a failed start whose release also fails reports the register failure first", async () => {
  await using repo = await gitRepo();
  const broken: OmhModule = {
    name: "broken",
    register: ({ defer }) => {
      defer(() => {
        throw new Error("cleanup failed");
      });
      throw new Error("boom");
    },
  };

  const error = await start(fakeHost(), { directory: repo.path }, [broken]).catch(
    (failure: unknown) => failure
  );

  expect(error).toBeInstanceOf(AggregateError);
  expect((error as AggregateError).errors.map((failure: Error) => failure.message)).toEqual([
    'OMH module "broken" failed to register',
    "OMH cleanup failed",
  ]);
});

test("a failing cleanup does not skip the others, and stop() reports every failure", async () => {
  await using repo = await gitRepo();
  const { log, mod } = recorder();
  const stop = await start(fakeHost(), { directory: repo.path }, [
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
  await using repo = await gitRepo();
  const { log, mod } = recorder();
  let stop = async () => {};
  stop = await start(fakeHost(), { directory: repo.path }, [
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
  await using repo = await gitRepo();
  const stop = await start(fakeHost(), { directory: repo.path }, [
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
  await using repo = await gitRepo();
  let ctx: ModuleContext | undefined;
  const stop = await start(fakeHost(), { directory: repo.path }, [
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
  await using repo = await gitRepo();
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

  await (await start(host, { directory: repo.path }, [everything]))();
  expect(Object.values(driver.live())).toEqual(Array(10).fill(0));

  await start(host, { directory: repo.path }, [everything]);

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
  await using repo = await gitRepo();
  const { host, driver } = createFakeHost();
  const twice: OmhModule = {
    name: "twice",
    register: async ({ host }) => {
      await host.onIdle(async () => {});
      await host.registerAgent({ id: AGENT.critic, mode: "internal" });
      await host.registerAgent({ id: AGENT.critic, mode: "internal" });
    },
  };

  await expect(start(host, { directory: repo.path }, [twice])).rejects.toThrow(
    'OMH module "twice" failed to register'
  );
  expect(driver.live()).toMatchObject({ onIdle: 0, registerAgent: 0 });
});

test("each module reads the options, parsed with every default filled in", async () => {
  await using repo = await gitRepo();
  let config: ModuleContext["config"] | undefined;
  const stop = await start(
    fakeHost(),
    { options: { fix: { maxRounds: 1 } }, directory: repo.path },
    [
      {
        name: "reader",
        register: (ctx) => {
          config = ctx.config;
        },
      },
    ]
  );
  await stop();

  expect(config?.fix).toEqual({ maxRounds: 1 });
  expect(config?.review).toEqual({ maxPerQuest: 2 });
});

test("invalid options reject before any module registers, naming the key", async () => {
  await using repo = await gitRepo();
  const { log, mod } = recorder();

  const started = start(fakeHost(), { options: { checkTimeoutMs: 0 }, directory: repo.path }, [
    mod("a"),
  ]);

  await expect(started).rejects.toThrow(
    "OMH options are invalid: checkTimeoutMs: expected a whole number of milliseconds"
  );
  expect(log).toEqual([]);
});

test("outside a git repo nothing registers, and stop resolves", async () => {
  await using dir = await tempDir();
  const { host, driver } = createFakeHost();
  const { log, mod } = recorder();

  const stop = await start(host, { directory: dir.path }, [mod("a")]);
  await stop();

  expect(log).toEqual([]);
  expect(Object.values(driver.live())).toEqual(Array(10).fill(0));
});

test("invalid options reject outside a git repo too", async () => {
  await using dir = await tempDir();

  const started = start(fakeHost(), { options: { checkTimeoutMs: 0 }, directory: dir.path });

  await expect(started).rejects.toThrow("OMH options are invalid: checkTimeoutMs");
});
