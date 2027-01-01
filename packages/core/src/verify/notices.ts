// What OMH says around `verify`: a notice per edge, one for a tree it cannot hash, and the
// escalation question. Pure: each renders from the state after the move and the event that took the
// edge. The user sees only a notice's label, and the Conductor only its text (#6).
import { keptFile, keptNote } from "../gate/kept-check";
import { type QuestState, type Receipt, receiptOn } from "../graph/quest";
import type { Event, Join, NoticeTemplate, StopFacts, Unsettled } from "../graph/types";
import type { Notice } from "../host/types";
import type { FeatureContext, RunnerParts } from "../runtime/module";
import {
  COMMAND_CHARS,
  changedMeanwhile,
  checkOutput,
  cut,
  hashError,
  lastLines,
  plural,
  quoted,
  short,
} from "../text";

const REASON_CHARS = 300;
const ASKED_TAIL_LINES = 20;

type Render<N = Notice> = (state: QuestState, event: Event) => N;

interface Notices extends Record<NoticeTemplate, Render<Notice | undefined>> {
  red: Render;
}

type Context = Pick<FeatureContext, "config" | "dir">;

export function createNotices({ config, dir }: Context): Notices {
  const { maxRounds } = config.fix;
  return {
    // Posted during a stop, it continues the run, so it comes only when there is a wait to explain:
    // a check to run. `green` is quiet in the other case. Read with the result or, when the user
    // ended the run, with their prompt, so the text says only what OMH started.
    verifying: (_, event) => {
      const stop = stopIn(event);
      if (!stop.needsCheck) return undefined;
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
      // Nothing ran and nobody has a step to take, so neither costs a model request (#127).
      if (join.noCheck === "none") return undefined;
      if (join.noCheck === "unnamed") return unnamed(join.tree);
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
          ...(join.unsettled ? [TELL_USER[join.unsettled.kind]] : []),
          "Push or open a PR if the user asked for one; otherwise tell them it's ready."
        ),
      };
    },
    red: (state, event) => {
      const join = joinIn(event);
      const round = `OMH ✗ round ${state.attempts.fix} of ${maxRounds}`;
      const head = dotted(round, checkResult(state, join));
      const receipt = receiptOn(state, join.tree);
      // Not "these": right after the output, that takes in what the output asks for (#135).
      const close = "Fix the failure, or tell the user why not.";
      const kept = receipt?.check?.source === "kept" ? [keptNote(dir)] : [];
      return {
        label: head,
        text: [head, checkOutput(receipt?.tail ?? ""), close, ...kept].join("\n\n"),
      };
    },
  };
}

/**
 * For a stop in a project with no check that OMH can take, so also where the one that is named can hide
 * its exit code. It asks nothing: a script has nobody to answer.
 */
const unnamed = (tree: string): Notice => ({
  label: "OMH ▸ no check yet: OMH asks at the next push",
  text:
    `OMH ▸ no check yet, so ${short(tree)} is unverified. ` +
    "OMH asks the user for one at the next push.",
  quiet: true,
});

/** For a stop whose tree git cannot hash. `reason` is git's, in the user's locale. */
export const unhashable = (reason: string): Notice => ({
  label: "OMH ! no tree hash: this stop is unverified",
  text:
    "OMH could not hash the work tree, so it verified nothing at this stop: " +
    `${hashError(reason, REASON_CHARS)}. Tell the user if you cannot fix it.`,
});

/** Asked once the ladder is spent. It renders from the state alone, where the last join's tree is. */
export function createEscalation({ config, dir }: Context): RunnerParts["questions"]["escalation"] {
  const { maxRounds } = config.fix;
  return (state) => {
    const { fix } = state.attempts;
    const receipt = state.lastJoin && receiptOn(state, state.lastJoin.tree);
    const output = lastLines(receipt?.tail ?? "", ASKED_TAIL_LINES);
    // Quoted, since the Conductor reads the question too, in the notice of its answer.
    const evidence = receipt
      ? [`${outcomeOf(receipt)}:`, output === "" ? "(no output)" : quoted(output)]
      : [];
    if (receipt?.check?.source === "kept") {
      evidence.push(
        `This check is your own answer, kept in \`${keptFile(dir)}\`. If it is the wrong command, ` +
          "delete that file, and OMH asks again."
      );
    }
    return {
      title: "the check still fails",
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

/** What the Conductor tells the user when OMH's run of the check gave no receipt. */
const TELL_USER: Readonly<Record<Unsettled["kind"], string>> = {
  // For a deny rule, and for the user's own no when a rule asks them.
  refused:
    "Tell the user no check ran: their permission rules, or their answer, did not let OMH run it",
  moved:
    "Tell the user: as long as files change while the check runs, OMH asks them before a push. An " +
    "untracked one that isn't part of the work can go in `.git/info/exclude`",
};

/** Names the command the result rests on, so a check that OMH read wrong shows at the first stop. */
function checkResult(state: QuestState, join: Join): string {
  const { unsettled } = join;
  if (unsettled !== undefined) {
    const name = cut(unsettled.check, COMMAND_CHARS);
    const why =
      unsettled.kind === "refused"
        ? `not allowed to run ${name}`
        : `${name} passed, but ${changedMeanwhile(unsettled.files)}`;
    return `${why}, so ${short(join.tree)} is unverified`;
  }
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

const dotted = (...all: string[]) => all.join(" · ");

/** `52s` or `1m52s`. */
function duration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1_000));
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes}m${seconds % 60}s` : `${seconds}s`;
}
