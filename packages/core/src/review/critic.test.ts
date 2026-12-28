import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CAST } from "@omh/assets";
import { AGENT, type HelperOptions } from "../host/types";
import { CRITIC_PERMISSIONS, READ_ONLY } from "../readonly";
import {
  type FakeHelper,
  questState,
  type Started,
  type StartOptions,
  startOnFake,
  treeOf,
} from "../testing";
import { changeBetween } from "./change";
import { critic, type ReviewRequest, runCritic } from "./critic";

const blocking = { path: "a.ts", line: 1, severity: "blocking", why: "Loses a row" } as const;
const minor = { path: "a.ts", line: 2, severity: "minor", why: "Names the old flag" } as const;

/** OMH with a Critic that does `helper` in 500 ms, and the request for a change of one file. */
async function reviewing(
  helper: () => FakeHelper | Promise<FakeHelper>,
  options: StartOptions["options"] = {}
): Promise<{ omh: Started; request: ReviewRequest }> {
  let at = 1_000;
  const createHelper = () => {
    at += 500;
    return helper();
  };
  const omh = await startOnFake({ options, now: () => at, script: { createHelper } });
  const hash = async () => {
    await writeFile(join(omh.repo.path, "a.ts"), `${randomUUID()}\n`);
    return treeOf(omh.repo.path);
  };
  const [from, tree] = [await hash(), await hash()];
  const change = await changeBetween(omh.repo.path, from, tree);
  const { signal } = new AbortController();
  const state = questState({ startTree: from });
  return { omh, request: { state, tree, change, fixMinors: false, signal } };
}

const helpers = (omh: Started) =>
  omh.driver.calls.flatMap((call): HelperOptions<unknown>[] =>
    call.method === "createHelper" ? [call.args[0]] : []
  );

test("the Critic is an internal agent that only reads, and is not there with the flag off", async () => {
  await using on = await startOnFake({ modules: [critic] });
  await using off = await startOnFake({
    modules: [critic],
    options: { flags: { critic: false } },
  });

  expect(on.driver.agent(AGENT.critic)).toEqual({
    id: AGENT.critic,
    mode: "internal",
    name: CAST.critic.name,
    color: CAST.critic.color,
    permissions: READ_ONLY,
  });
  expect(off.driver.live().registerAgent).toBe(0);
});

test("a review is one helper of the quest's session, with the brief and the user's options", async () => {
  const options = { critic: { model: "some/model", timeoutMs: 5_000 } };
  const { omh, request } = await reviewing(() => ({ submits: [{ defects: [] }] }), options);
  await using _ = omh;

  await runCritic(omh.ctx, request);

  const [helper, ...others] = helpers(omh);
  expect(others).toEqual([]);
  expect(helper).toMatchObject({
    parent: { id: "s1" },
    agent: AGENT.critic,
    model: "some/model",
    permissions: CRITIC_PERMISSIONS,
    timeoutMs: 5_000,
    submit: { maxInvalid: 2 },
  });
  expect(helper?.prompt).toContain(`# Review the change from tree ${request.state.startTree} to`);
});

test.each([
  ["fix", [minor, blocking], { blocking: 1, minor: 1 }],
  ["ship", [minor], { blocking: 0, minor: 1 }],
  ["ship", [], { blocking: 0, minor: 0 }],
] as const)("the verdict is %s for %j, and goes to the trace", async (verdict, defects, counts) => {
  const model = "the/conductors";
  const { omh, request } = await reviewing(() => ({ submits: [{ defects }], model }));
  await using _ = omh;

  expect(await runCritic(omh.ctx, request)).toEqual({
    kind: "reviewed",
    review: { tree: request.tree, verdict, defects: [...defects] },
    failure: undefined,
  });
  const [row, ...others] = await omh.rows();
  expect(others).toEqual([]);
  expect(row).toEqual({
    v: 1,
    kind: "review",
    ts: 1_500,
    session: "s1",
    quest: 1,
    mode: "review",
    verdict,
    ...counts,
    ms: 500,
    tree: request.tree,
    from: request.state.startTree,
    model,
  });
});

test.each([
  ["minor defects alone", [minor], { verdict: "ship", fixMinors: true }],
  ["one beside a blocking defect", [minor, blocking], { verdict: "fix", fixMinors: true }],
  ["a blocking one alone", [blocking], { verdict: "fix" }],
  ["none", [], { verdict: "ship" }],
] as const)(
  "asked for its minor defects to be fixed, a review marks them: %s",
  async (_, defects, came) => {
    const { omh, request } = await reviewing(() => ({ submits: [{ defects }] }));
    await using _omh = omh;

    expect(await runCritic(omh.ctx, { ...request, fixMinors: true })).toEqual({
      kind: "reviewed",
      review: { tree: request.tree, defects: [...defects], ...came },
      failure: undefined,
    });
  }
);

test("a blocking defect described in too many words is cut, and still counts at the first submit", async () => {
  const wordy = { ...blocking, why: "x".repeat(590) };
  const { omh, request } = await reviewing(() => ({ submits: [{ defects: [wordy] }] }));
  await using _ = omh;

  expect(await runCritic(omh.ctx, request)).toEqual({
    kind: "reviewed",
    review: {
      tree: request.tree,
      verdict: "fix",
      defects: [{ ...blocking, why: `${"x".repeat(399)}…` }],
    },
    failure: undefined,
  });
});

describe("a defect that the Critic numbers as one the user has let through", () => {
  const other = { path: "b.ts", line: 3, severity: "blocking", why: "Never closes" } as const;
  /** What comes of a review that submits `defects`, with `blocking` and then `other` settled. */
  const review = async (...defects: unknown[]) => {
    const { omh, request } = await reviewing(() => ({ submits: [{ defects }] }));
    await using _ = omh;
    const state = { ...request.state, settled: [blocking, other] };
    const reviewed = await runCritic(omh.ctx, { ...request, state });
    if (reviewed.kind === "aborted") throw new Error("aborted");
    const { verdict, defects: kept } = reviewed.review;
    return { verdict, defects: kept, row: (await omh.rows())[0] };
  };

  test("is left out of the review, and the trace counts it", async () => {
    const found = await review(
      { ...blocking, line: 9, settled: 1 },
      { ...other, settled: 2 },
      minor
    );

    expect(found).toMatchObject({ verdict: "ship", defects: [minor] });
    expect(found.row).toMatchObject({ verdict: "ship", blocking: 0, minor: 1, settled: 2 });
  });

  test("hides no other defect beside it", async () => {
    const found = await review({ ...blocking, settled: 1 }, { ...blocking, why: "And a column" });

    expect(found.verdict).toBe("fix");
    expect(found.defects).toEqual([{ ...blocking, why: "And a column" }]);
    expect(found.row).toMatchObject({ verdict: "fix", blocking: 1, settled: 1 });
  });

  test.each([
    ["another file's", 2],
    ["one past the list", 3],
    ["0", 0],
    ["null", null],
    ["a string", "1"],
  ])("still blocks when the number is %s", async (_, settled) => {
    const found = await review({ ...blocking, settled });

    expect(found).toMatchObject({ verdict: "fix", defects: [blocking] });
    expect(found.defects[0]).not.toHaveProperty("settled");
    expect(found.row).not.toHaveProperty("settled");
  });
});

const invalid = { defects: [{ ...minor, why: "" }] };
test.each<[string, FakeHelper, string]>([
  ["runs out of time", { ms: 900_001 }, "it ran past 900000 ms"],
  [
    "submits twice what the schema refuses",
    { submits: [invalid, invalid] },
    "the schema refused 2 submits",
  ],
  ["ends with no answer", {}, "the helper ended without a valid submit"],
])("a Critic that %s gives the verdict error, and says why", async (_, helper, failure) => {
  const { omh, request } = await reviewing(() => helper, { critic: { model: "some/model" } });
  await using _omh = omh;

  expect(await runCritic(omh.ctx, request)).toEqual({
    kind: "reviewed",
    review: { tree: request.tree, verdict: "error", defects: [] },
    failure,
  });
  expect(await omh.rows()).toMatchObject([
    { verdict: "error", blocking: 0, minor: 0, model: "some/model", detail: failure },
  ]);
});

test("a change git cannot read gives the verdict error, with no helper", async () => {
  const { omh, request } = await reviewing(() => ({}), { critic: { model: "some/model" } });
  await using _ = omh;

  const change = { kind: "failed", reason: "bad object" } as const;
  const reviewed = await runCritic(omh.ctx, { ...request, change });

  expect(reviewed).toMatchObject({ review: { verdict: "error" }, failure: "bad object" });
  expect(helpers(omh)).toEqual([]);
  const [row] = await omh.rows();
  expect(row).not.toHaveProperty("from");
  expect(row).not.toHaveProperty("model");
});

test("aborted before or while the helper runs, it leaves no row", async () => {
  const started = Promise.withResolvers<void>();
  const { omh, request } = await reviewing(() => {
    started.resolve();
    return new Promise<never>(() => {});
  });
  await using _ = omh;
  const call = new AbortController();

  const running = runCritic(omh.ctx, { ...request, signal: call.signal });
  await started.promise;
  call.abort();

  expect(await running).toEqual({ kind: "aborted" });
  expect(await runCritic(omh.ctx, { ...request, signal: call.signal })).toEqual({
    kind: "aborted",
  });
  expect(helpers(omh)).toHaveLength(1);
  expect(await omh.rows()).toEqual([]);
});
