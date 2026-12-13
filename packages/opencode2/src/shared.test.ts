import { expect, test } from "bun:test";
import { both, type FanOut, fanOut, once, remember, shared } from "./shared";

test("once runs its release a single time", async () => {
  let runs = 0;
  const release = once(async () => {
    runs += 1;
  });
  await Promise.all([release(), release()]);
  await release();
  expect(runs).toBe(1);
});

test("a shared registration opens at the first hold and closes at the last release", async () => {
  const log: string[] = [];
  const hold = shared(async () => {
    log.push("open");
    return async () => {
      log.push("close");
    };
  });
  const a = await hold();
  const b = await hold();
  await a();
  await a();
  expect(log).toEqual(["open"]);
  await b();
  expect(log).toEqual(["open", "close"]);
  const c = await hold();
  await c();
  expect(log).toEqual(["open", "close", "open", "close"]);
});

test("a registration that fails to open is tried again at the next hold", async () => {
  let attempts = 0;
  const hold = shared(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("host refused");
    return async () => {};
  });
  await expect(hold()).rejects.toThrow("host refused");
  await (await hold())();
  expect(attempts).toBe(2);
});

test("a fan-out lists its members in the order they came, and removes each before letting go", async () => {
  const log: string[] = [];
  const fan: FanOut<string> = fanOut(async () => {
    log.push("open");
    return async () => {
      log.push(`close with ${fan.list().length} members`);
    };
  });
  const first = await fan.add("first");
  const second = await fan.add("second");
  expect(fan.list()).toEqual(["first", "second"]);
  await first();
  expect(fan.list()).toEqual(["second"]);
  await second();
  expect(log).toEqual(["open", "close with 0 members"]);
});

test("a member whose hold fails is not kept", async () => {
  let attempts = 0;
  const fan = fanOut<string>(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("host refused");
    return async () => {};
  });
  await expect(fan.add("refused")).rejects.toThrow("host refused");
  const release = await fan.add("kept");
  expect(fan.list()).toEqual(["kept"]);
  await release();
});

test("both releases in reverse, and the first alone when the second fails", async () => {
  const log: string[] = [];
  const holder = (name: string) => async () => {
    log.push(`hold ${name}`);
    return async () => {
      log.push(`release ${name}`);
    };
  };
  await (await both(holder("a"), holder("b")))();
  expect(log).toEqual(["hold a", "hold b", "release b", "release a"]);

  log.length = 0;
  const failing = async () => {
    throw new Error("no");
  };
  await expect(both(holder("a"), failing)).rejects.toThrow("no");
  expect(log).toEqual(["hold a", "release a"]);
});

test("remember keeps the newest entries, a key set again counting as new", () => {
  const map = new Map<string, number>();
  remember(map, "a", 1, 2);
  remember(map, "b", 2, 2);
  remember(map, "a", 3, 2);
  remember(map, "c", 4, 2);
  expect([...map]).toEqual([
    ["a", 3],
    ["c", 4],
  ]);
});
