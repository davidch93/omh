// What OMH says around `verify`: a notice per edge, one for a tree it cannot hash, and the
// escalation question. Pure: each renders from the state after the move and the event that took the
// edge. The user sees only a notice's label, and the Conductor only its text (#6).
import type { Config } from "../config";
import { passing, type QuestState, type Receipt, receiptOn } from "../graph/quest";
import type { Event, Join, NoticeTemplate, StopFacts } from "../graph/types";
import type { Notice } from "../host/types";
import type { RunnerParts } from "../runtime/module";
import { COMMAND_CHARS, cut, FAILURE_LINES, lastLines, plural, short } from "../text";

const REASON_CHARS = 300;
const STEP_CHARS = 200;
const ASKED_TAIL_LINES = 20;

type Render<N = Notice> = (state: QuestState, event: Event) => N;

interface Notices extends Record<Exclude<NoticeTemplate, "verifying">, Render> {
  /** `undefined` when there is no wait to explain. */
  verifying: Render<Notice | undefined>;
}

export function createNotices(config: Config): Notices {
  const { maxRounds } = config.fix;
  return {
    // Posted during a stop, it continues the run, so it comes only when there is a wait to explain:
    // a check to run. `green` is quiet in the other case. Read with the result or, after an
    // interrupt, with the user's next prompt, so the text says only what OMH started.
    verifying: (state, event) => {
      const stop = stopIn(event);
      if (passing(state, stop.tree) !== undefined) return undefined;
      const tree = short(stop.tree);
      return {
        label: `OMH ▸ verifying ${tree}`,
        text: `OMH started verifying tree ${tree}.`,
      };
    },
    // The Conductor reads a notice as the user's message, so no text tells it to push: that
    // publishes the work, and only the user's request should start it.
    green: (state, event) => {
      const join = joinIn(event);
      const mark = join.check === "pass" ? "✓" : "!";
      const check = checkResult(state, join);
      const label = `OMH ${mark} ${check}`;
      const result = `OMH ${mark} ${check}${ranBy(state, join)}`;
      // The pass was there before the stop, from the Conductor's run or from OMH's at a push, so no
      // `verifying` came first and the run may end. The text comes with the user's next prompt, so it
      // gives the result and asks for nothing: they may just have said no to a push.
      if (join.check === "pass" && !join.ranCheck) {
        return { label, text: result, quiet: true };
      }
      return {
        label,
        text: dotted(
          result,
          ...(join.check === "unverified" ? [NO_CHECK] : []),
          "Push or open a PR if the user asked for one; otherwise tell them it's ready."
        ),
      };
    },
    red: (state, event) => {
      const join = joinIn(event);
      const round = `OMH ✗ round ${state.attempts.fix} of ${maxRounds}`;
      const head = dotted(round, checkResult(state, join));
      const tail = tailOf(receiptOn(state, join.tree), FAILURE_LINES);
      const close = "Fix these, or tell the user why not.";
      return { label: head, text: [head, tail, close].join("\n\n") };
    },
    step: (state) => {
      const steps = state.plan?.steps ?? [];
      const at = steps.findIndex((step) => !step.done);
      const next = `next: ${cut(steps[at]?.text ?? "", STEP_CHARS)}`;
      if (at < 1) {
        const none = "step 1 of the plan is not ticked yet";
        return { label: `OMH ✓ checked, but ${none}`, text: dotted("Checked ✓", none, next) };
      }
      return {
        label: `OMH ✓ step ${at} of ${steps.length} checked`,
        text: dotted(`Step ${at} checked ✓`, next),
      };
    },
  };
}

/** For a stop whose tree git cannot hash. `reason` is git's, in the user's locale. */
export const unhashable = (reason: string): Notice => ({
  label: "OMH ! no tree hash: this stop is unverified",
  text:
    "OMH could not hash the work tree, so it verified nothing at this stop: " +
    `${cut(reason, REASON_CHARS)}. Tell the user if you cannot fix it.`,
});

/** Asked once the ladder is spent. It renders from the state alone, where the last join's tree is. */
export function createEscalation(config: Config): RunnerParts["questions"]["escalation"] {
  const { maxRounds } = config.fix;
  return (state) => {
    const { fix } = state.attempts;
    const receipt = state.lastJoin && receiptOn(state, state.lastJoin.tree);
    const evidence =
      receipt && receipt.exit !== 0
        ? [`${outcomeOf(receipt)}:`, tailOf(receipt, ASKED_TAIL_LINES)]
        : [];
    return {
      text: [
        `Still red after ${plural(fix, "fix round")}.`,
        ...evidence,
        `Keep fixing allows up to ${plural(maxRounds, "more round")}, fewer if a failure repeats.`,
      ].join("\n\n"),
      options: [
        { id: "continue", label: "Keep fixing" },
        { id: "stop", label: "Stop here" },
      ],
    };
  };
}

/** The stop that entered `verify`. Only a stop does, so any other event is a bug. */
export function stopIn(event: Event): StopFacts {
  if (event.on !== "idle") throw new Error(`verify was entered on ${event.on}, not by a stop`);
  return event.stop;
}

function joinIn(event: Event): Join {
  if (event.on !== "joined") throw new Error(`a join's notice was rendered on ${event.on}`);
  return event.join;
}

/** For a check that is missing, and for one that OMH won't run, since it could hide a failure. */
const NO_CHECK =
  "Tell the user no check ran. For one that OMH can run, they set OMH's `check` option, or give " +
  "AGENTS.md a Checks section with one command in a shell block, alone, as in `npm test`, or several " +
  "joined by `&&`";

/** Names the command the result rests on, so a check that OMH read wrong shows at the first stop. */
function checkResult(state: QuestState, join: Join): string {
  if (join.check === "unverified")
    return `no check it can run, so ${short(join.tree)} is unverified`;
  const receipt = receiptOn(state, join.tree);
  // A pass whose tree could not be hashed afterwards is recorded for none.
  return receipt ? outcomeOf(receipt) : `the check passed on ${short(join.tree)}`;
}

function outcomeOf({ command, exit, tree }: Receipt): string {
  const name = cut(command, COMMAND_CHARS);
  // `null` is a run that timed out or that a signal ended.
  const verb = exit === null ? "did not finish" : exit === 0 ? "passed" : "failed";
  return `${name} ${verb} on ${short(tree)}`;
}

function ranBy(state: QuestState, join: Join): string {
  const receipt = join.check === "pass" ? receiptOn(state, join.tree) : undefined;
  if (receipt === undefined) return "";
  return receipt.by === "agent" ? " (your run, witnessed)" : ` (ran once, ${duration(receipt.ms)})`;
}

const tailOf = (receipt: Receipt | undefined, lines: number): string =>
  lastLines(receipt?.tail ?? "", lines) || "(no output)";

const dotted = (...all: string[]) => all.join(" · ");

/** `52s` or `1m52s`. */
function duration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1_000));
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes}m${seconds % 60}s` : `${seconds}s`;
}
