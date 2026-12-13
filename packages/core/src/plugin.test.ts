import { expect, test } from "bun:test";
import { start } from "./plugin";
import type { Cleanup, ModuleContext, OmhModule } from "./runtime/module";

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

  await (await start(modules))();
  await (await start(modules))();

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

  await (await start([slow, mod("b")]))();

  expect(log).toEqual(["register slow", "register b", "cleanup b", "cleanup slow"]);
});

test("a second stop() does nothing", async () => {
  const { log, mod } = recorder();
  const stop = await start([mod("a")]);

  await stop();
  await stop();

  expect(log).toEqual(["register a", "cleanup a"]);
});

test("stop() aborts the signal before any cleanup runs", async () => {
  const seen: boolean[] = [];
  const stop = await start([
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

  const started = start([mod("a"), broken, mod("c")]);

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

  const error = await start([broken]).catch((failure: unknown) => failure);

  expect(error).toBeInstanceOf(AggregateError);
  expect((error as AggregateError).errors.map((failure: Error) => failure.message)).toEqual([
    'OMH module "broken" failed to register',
    "OMH cleanup failed",
  ]);
});

test("a failing cleanup does not skip the others, and stop() reports every failure", async () => {
  const { log, mod } = recorder();
  const stop = await start([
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
  stop = await start([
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
  const stop = await start([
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
  const stop = await start([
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
