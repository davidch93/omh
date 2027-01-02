// Every check, in the order they run. `checks/` holds them, one file for each subject.
import { readFileSync } from "node:fs";
import { type Check, expect } from "./check";
import { AGENTS } from "./checks/agents";
import { CALLS } from "./checks/calls";
import { HELPERS } from "./checks/helpers";
import { MOVES } from "./checks/moves";
import { OWN_RUN } from "./checks/own-run";
import { QUESTIONS } from "./checks/questions";
import { RELEASE } from "./checks/release";
import { SCOUTS } from "./checks/scouts";
import { SCRIPTS } from "./checks/scripts";
import { SETUP } from "./checks/setup";
import { COMMANDS, FAILURE_LOGGED } from "./checks/slash-commands";
import { SPENT } from "./checks/spent";
import { STOPS } from "./checks/stops";
import { SUBAGENTS } from "./checks/subagents";
import { USAGE } from "./checks/usage";

/** Last, so it covers every hook that the other checks drove, and each payload that none reads. */
const NOTHING_LOGGED: Check = {
  name: "every host payload parsed, and no handler threw: the debug log has no invalid or error line but that of the command which fails on purpose",
  run: async (env) => {
    const lines = readFileSync(env.debugLog, "utf8").split("\n");
    const bad = lines.filter(
      (line) => /^\S+ (invalid|error) /.test(line) && !line.includes(FAILURE_LOGGED)
    );
    expect(bad.length === 0, bad.join("\n      "));
  },
};

/**
 * One server runs them all, in this order. `SPENT` and `HELPERS` hold every check that starts a helper,
 * and come first: OMH in a project that a later check opens hears of every session, and would log an error for
 * a helper's that is already gone.
 */
export const CHECKS: readonly Check[] = [
  ...SPENT,
  ...HELPERS,
  ...CALLS,
  ...STOPS,
  ...QUESTIONS,
  ...AGENTS,
  ...COMMANDS,
  ...SUBAGENTS,
  ...SCOUTS,
  ...SCRIPTS,
  ...USAGE,
  ...MOVES,
  ...OWN_RUN,
  ...SETUP,
  ...RELEASE,
  NOTHING_LOGGED,
];
