import { expect, test } from "bun:test";
import { createQueues } from "./queue";

test("one key's operations run one at a time, in call order, and other keys run beside them", async () => {
  const queues = createQueues();
  const gate = Promise.withResolvers<void>();
  const log: string[] = [];

  const first = queues.run("s1", async () => {
    log.push("s1 first starts");
    await gate.promise;
    log.push("s1 first ends");
  });
  const second = queues.run("s1", async () => {
    log.push("s1 second");
  });
  await queues.run("s2", async () => {
    log.push("s2");
  });
  gate.resolve();
  await Promise.all([first, second]);

  expect(log).toEqual(["s1 first starts", "s2", "s1 first ends", "s1 second"]);
});

test("a failed operation rejects its caller and the queue goes on", async () => {
  const queues = createQueues();

  const failed = queues.run("s1", async () => {
    throw new Error("boom");
  });
  const next = queues.run("s1", async () => "ran");

  await expect(failed).rejects.toThrow("boom");
  expect(await next).toBe("ran");
});

test("drained waits for every queue, counting what was queued meanwhile", async () => {
  const queues = createQueues();
  const log: string[] = [];
  void queues.run("s1", async () => {
    log.push("first");
    void queues.run("s2", async () => {
      log.push("queued meanwhile");
    });
  });

  await queues.drained();

  expect(log).toEqual(["first", "queued meanwhile"]);
});
