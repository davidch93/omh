import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { interruptedEvent, logged, recorder, type StubEvent } from "../testing";
import { createEvents } from "./events";

test("a stream that ends or fails is subscribed to again, and the failure alone is logged", async () => {
  const { lines, log } = recorder();
  const done = Promise.withResolvers<void>();
  /** One subscription each: the first ends, the second fails, the third stays open. */
  const streams: (() => AsyncGenerator<StubEvent>)[] = [
    async function* () {
      yield interruptedEvent("ses_1");
    },
    async function* () {
      yield interruptedEvent("ses_2");
      throw new Error("the stream broke");
    },
    async function* () {
      yield interruptedEvent("ses_3");
      await done.promise;
    },
  ];
  const context = { event: { subscribe: () => streams.shift()?.() } };
  const waits: number[] = [];
  const wait = async (ms: number) => void waits.push(ms);
  const listen = createEvents(context as unknown as Pick<Plugin.Context, "event">, log, wait);

  const heard: string[] = [];
  const last = Promise.withResolvers<void>();
  const release = await listen(({ data }) => {
    heard.push(data.sessionID);
    if (data.sessionID === "ses_3") last.resolve();
  });
  await last.promise;
  const released = release();
  done.resolve();
  await released;

  expect(heard).toEqual(["ses_1", "ses_2", "ses_3"]);
  expect(waits.slice(0, 2)).toEqual([1_000, 1_000]);
  expect(logged(lines, "error").map(({ fields }) => fields)).toEqual([
    { hook: "event stream", error: expect.stringContaining("the stream broke") },
  ]);
});
