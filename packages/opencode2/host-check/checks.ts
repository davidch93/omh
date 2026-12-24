// Every check of a host behaviour that the adapter relies on, each named for the port methods it proves
// and the spike that first measured it. Each drives a session through the stub model and reads what
// the probe plugin recorded.
import { readFileSync } from "node:fs";
import { type Check, expect } from "./check";
import { AGENTS } from "./checks/agents";
import { CALLS } from "./checks/calls";
import { HELPERS } from "./checks/helpers";
import { MOVES } from "./checks/moves";
import { OWN_RUN } from "./checks/own-run";
import { QUESTIONS } from "./checks/questions";
import { SCOUTS } from "./checks/scouts";
import { SCRIPTS } from "./checks/scripts";
import { SETUP } from "./checks/setup";
import { STOPS } from "./checks/stops";
import { SUBAGENTS } from "./checks/subagents";
import { USAGE } from "./checks/usage";

/** Last, so it covers every hook that the other checks drove, and each payload that none reads. */
const NOTHING_LOGGED: Check = {
  name: "every host payload parsed, and no handler threw: the debug log has no invalid or error line",
  run: async (env) => {
    const lines = readFileSync(env.debugLog, "utf8").split("\n");
    const bad = lines.filter((line) => /^\S+ (invalid|error) /.test(line));
    expect(bad.length === 0, bad.join("\n      "));
  },
};

/**
 * One server runs them all, in this order. `HELPERS` holds every check that starts a helper, and comes
 * first: OMH in a project that a later check opens hears of every session, and would log an error for
 * a helper's that is already gone. `USAGE` reads the totals of every session before it.
 */
export const CHECKS: readonly Check[] = [
  ...HELPERS,
  ...CALLS,
  ...STOPS,
  ...QUESTIONS,
  ...AGENTS,
  ...SUBAGENTS,
  ...SCOUTS,
  ...SCRIPTS,
  ...USAGE,
  ...MOVES,
  ...OWN_RUN,
  ...SETUP,
  NOTHING_LOGGED,
];
