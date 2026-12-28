import { expect, test } from "bun:test";
import { questState } from "../testing";
import { lookedAgain, lookedIn, unseenFrom, untouched } from "./looked";

const stats = { ...questState().stats, toolCalls: 4 };
const s = questState({ node: "ready", looked: { tree: "t1", toolCalls: 4 }, shells: 1, stats });
const worked = { ...s, stats: { ...stats, toolCalls: 5 } };

test("untouched: no tool ran since OMH last looked, and no shell has ended", () => {
  expect([2, 1, 0].map((shells) => untouched(s, shells))).toEqual([true, true, false]);
  expect(untouched(worked, 1)).toBe(false);
  expect(untouched(questState(), 0)).toBe(false);
});

test("unseenFrom: the tree OMH last looked at, once a tool ran since", () => {
  expect([s, worked, questState()].map(unseenFrom)).toEqual([undefined, "t1", undefined]);
});

test("lookedIn: none in another folder than the one it was in", () => {
  const here = { ...s, root: "/repo" };

  expect(lookedIn(here, "/repo")).toBe(here);
  expect(lookedIn(here, "/worktree")).toEqual({ ...here, looked: undefined });
});

test("lookedAgain: from this stop on, unless a report is still to come", () => {
  const stop = (reports: number) => ({ tree: "t2", background: { reports, shells: 0 } });

  const again = lookedAgain(worked, stop(0));

  expect(again).toEqual({ ...worked, shells: 0, looked: { tree: "t2", toolCalls: 5 } });
  expect(lookedAgain(worked, stop(1))).toBe(worked);
});
