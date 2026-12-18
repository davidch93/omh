import { expect, test } from "bun:test";
import { createShare } from "./share";

type Result = { kind: "done"; run: number } | { kind: "aborted" };

const live = () => new AbortController().signal;

test("calls for one key at once share a run, and a later call starts its own", async () => {
  const share = createShare<Result>();
  let runs = 0;
  const start = async (): Promise<Result> => ({ kind: "done", run: ++runs });
  const both = (...keys: string[]) => Promise.all(keys.map((key) => share(key, live(), start)));

  expect(await both("a", "a")).toEqual([
    { kind: "done", run: 1 },
    { kind: "done", run: 1 },
  ]);
  expect(await both("a", "b")).toEqual([
    { kind: "done", run: 2 },
    { kind: "done", run: 3 },
  ]);
});

test("a call still wanted when the run it shares is aborted starts its own", async () => {
  const share = createShare<Result>();
  const first = new AbortController();
  const ended = Promise.withResolvers<Result>();

  const dropped = share("a", first.signal, () => ended.promise);
  const wanted = share("a", live(), async () => ({ kind: "done", run: 2 }));
  first.abort();
  ended.resolve({ kind: "aborted" });

  expect(await Promise.all([dropped, wanted])).toEqual([
    { kind: "aborted" },
    { kind: "done", run: 2 },
  ]);
});

test("a result that came before the abort still serves the other call", async () => {
  const share = createShare<Result>();
  const first = new AbortController();
  const start = async (): Promise<Result> => {
    first.abort();
    return { kind: "done", run: 1 };
  };

  const owner = share("a", first.signal, start);

  expect(await share("a", live(), start)).toEqual({ kind: "done", run: 1 });
  await owner;
});

test("a run that throws fails each call that shares it, and the next call starts afresh", async () => {
  const share = createShare<Result>();
  const broken = async () => {
    throw new Error("boom");
  };

  const both = await Promise.allSettled([share("a", live(), broken), share("a", live(), broken)]);

  expect(both.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
  expect(await share("a", live(), async () => ({ kind: "done", run: 1 }))).toEqual({
    kind: "done",
    run: 1,
  });
});
