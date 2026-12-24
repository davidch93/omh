import { describe, expect, test } from "bun:test";
import { logged, replyForm, stubHost } from "../testing";

const session = { id: "ses_1" };

test("an open question is any form still pending in the session", async () => {
  const { stub, host } = stubHost();
  expect(await host.hasOpenQuestion(session)).toBe(false);
  const answer = host.ask(
    session,
    { title: "go", text: "Go?", options: [{ id: "y", label: "Yes" }] },
    {
      signal: new AbortController().signal,
    }
  );
  await stub.settle();
  expect(await host.hasOpenQuestion(session)).toBe(true);
  expect(await host.hasOpenQuestion({ id: "ses_2" })).toBe(false);
  const [formID] = stub.forms.keys();
  replyForm(stub, formID as string, { answer: "y" });
  await answer;
  expect(await host.hasOpenQuestion(session)).toBe(false);
});

describe("the active goal", () => {
  test.each([
    [{ objective: "Ship v0", status: "active" }, { text: "Ship v0" }],
    [{ objective: "Ship v0", status: "paused" }, undefined],
    [null, undefined],
  ])("%j is %j", async (goal, expected) => {
    const { stub, host } = stubHost();
    stub.goals.set("ses_1", goal);
    expect(await host.activeGoal(session)).toEqual(expected);
    expect(stub.callsOf("rpc opencode.goal.get")).toEqual([{ sessionID: "ses_1" }]);
  });

  test("a reply the goal plugin should not send is logged, and no goal", async () => {
    const { stub, host, lines } = stubHost();
    stub.goals.set("ses_1", { goal: "?" });
    expect(await host.activeGoal(session)).toBeUndefined();
    expect(logged(lines, "error").map((line) => line.fields?.hook)).toEqual(["activeGoal"]);
  });
});
