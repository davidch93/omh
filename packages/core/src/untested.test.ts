import { expect, test } from "bun:test";
import { AGENT, type SessionRef } from "./host/types";
import { callsTo, type Started, startOnFake, userPrompt } from "./testing";

const starting = () => startOnFake({ untested: "2.8.0" });
const prompting = ({ driver }: Started, agent: string, session: SessionRef = { id: "s1" }) =>
  driver.emitUserPrompt(userPrompt("add a file", { agent, session }));
const told = (omh: Started) => callsTo(omh, "postNotice").map(({ args: [session] }) => session.id);

test("on an untested release, what the user and the Conductor read with the session's first prompt", async () => {
  await using omh = await starting();

  await prompting(omh, AGENT.conductor);

  expect(callsTo(omh, "postNotice").map(({ args: [, notice] }) => notice)).toMatchInlineSnapshot(`
    [
      {
        "label": "OMH ! not tested on OpenCode 2.8.0, so a push may go out unchecked. To upgrade OMH: opencode plugin update",
        "text": "OMH has not been tested on OpenCode 2.8.0, so it may miss a push. Go on with the task.",
        "withPrompt": true,
      },
    ]
  `);
});

test("each session is told once, however many prompts it gets", async () => {
  await using omh = await starting();

  await prompting(omh, AGENT.conductor);
  await prompting(omh, AGENT.conductor);
  await prompting(omh, AGENT.conductor, { id: "s2" });
  await prompting(omh, AGENT.conductor);

  expect(told(omh)).toEqual(["s1", "s2"]);
});

test("no other agent is told, nor a subagent, and a session that comes to the Conductor later still is", async () => {
  await using omh = await starting();

  await prompting(omh, "build");
  await prompting(omh, AGENT.plan);
  await prompting(omh, AGENT.conductor, { id: "s2", parentID: "s1" });
  expect(told(omh)).toEqual([]);

  await prompting(omh, AGENT.conductor);
  expect(told(omh)).toEqual(["s1"]);
});

test("on a tested release nobody is told", async () => {
  await using omh = await startOnFake();

  await prompting(omh, AGENT.conductor);

  expect(told(omh)).toEqual([]);
});
