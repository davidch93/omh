import { expect, test } from "bun:test";
import { AGENT, start } from "@omh/core";
import { gitRepo } from "@omh/core/testing";
import { createOpenCodeHost } from "./host";
import { createStub } from "./testing";

test("a reload leaves exactly one registration per hook", async () => {
  await using repo = await gitRepo();
  // A module that makes every registration; core keeps its module type to itself.
  const everything: NonNullable<Parameters<typeof start>[2]>[number] = {
    name: "everything",
    register: async ({ host }) => {
      await host.onUserPrompt(async () => {});
      await host.onToolBefore(async () => undefined);
      await host.onToolAfter(async () => {});
      await host.onIdle(async () => {});
      await host.onUsage(async () => {});
      await host.transformAgent(AGENT.explore, (agent) => agent);
      await host.registerAgent({ id: AGENT.critic, mode: "internal" });
      await host.registerCommand({
        name: "probe",
        description: "Probe",
        agent: AGENT.conductor,
        text: (typed) => typed,
      });
    },
  };
  const stub = createStub({ directory: repo.path });
  const once = {
    "session:prompt": 1,
    "tool:execute.before": 1,
    "shell:create.before": 1,
    "tool:execute.after": 1,
    "session:experimental.idle": 1,
    "agent.transform": 1,
    "command.transform": 1,
    // For the agents' rules, and for a script's requests.
    "permission:evaluate": 2,
    events: 1,
  };
  const setup = () =>
    start(
      createOpenCodeHost(stub.context, { log: () => {}, home: "/home/user" }),
      { directory: repo.path },
      [everything]
    );

  const stop = await setup();
  expect(stub.live()).toEqual(once);
  await stop();
  expect(stub.live()).toEqual({});
  const again = await setup();
  expect(stub.live()).toEqual(once);
  await again();
  expect(stub.live()).toEqual({});
});
