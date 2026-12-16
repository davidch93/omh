// What OMH says around `verify`: a notice per edge, one for a tree it cannot hash, and the
// escalation question. Pure: each renders from the state after the move and the event that took the
// edge. The user sees only a notice's label, and the Conductor only its text (#6).
import type { Config } from "../config";
import { checkAlone } from "../gate/commands";
import { receiptOn } from "../gate/receipts";
import { reviewDue } from "../graph/guards";
import { passing, type QuestState, type Receipt, type Review } from "../graph/quest";
import type { Event, Join, NoticeTemplate, StopFacts } from "../graph/types";
import type { Notice } from "../host/types";
import type { RunnerParts } from "../runtime/runner";
import { COMMAND_CHARS, cut, FAILURE_LINES, lastLines, oneLine, short } from "../text";

const REASON_CHARS = 300;
const STEP_CHARS = 200;
const ASKED_TAIL_LINES = 20;
const DEFECTS_SHOWN = 5;

type Render<N = Notice> = (state: QuestState, event: Event) => N;

/** Every notice but `diagnosis`, which #22 builds beside its effect. */
interface Notices extends Record<Exclude<NoticeTemplate, "verifying" | "diagnosis">, Render> {
  /** `undefined` when there is no wait to explain. */
  verifying: Render<Notice | undefined>;
}

export function createNotices(config: Config): Notices {
  const { maxRounds } = config.fix;
  return {
    // Posted during a stop, it continues the run, so it comes only when there is a wait to explain:
    // a check to run, or a review. `green` is quiet in the other case. Read with the result or,
    // after an interrupt, with the user's next prompt, so the text says only what OMH started.
    verifying: (state, event) => {
      const stop = stopIn(event);
      const review = reviewDue(state, stop, config);
      if (!review && passing(state, stop.tree) !== undefined) return undefined;
      const tree = short(stop.tree);
      return {
        label: `OMH ▸ verifying ${tree}${review ? " with the Critic" : ""}`,
        text: `OMH started verifying tree ${tree}.`,
      };
    },
    // The Conductor reads a notice as the user's message, so no text tells it to push: that
    // publishes the work, and only the user's request should start it.
    green: (state, event) => {
      const join = joinIn(event);
      const mark = join.check === "pass" ? "✓" : "!";
      const [check, ...critic] = verdicts(state, join);
      const label = `OMH ${mark} ${dotted(check, ...critic)}`;
      const result = `OMH ${mark} ${check}${ranBy(state, join)}`;
      // The pass was there before the stop, from the Conductor's run or from OMH's at a push, so no
      // `verifying` came first and the run may end. The text comes with the user's next prompt, so it
      // gives the result and asks for nothing: they may just have said no to a push.
      if (join.check === "pass" && !join.ranCheck && join.critic === "skipped") {
        return { label, text: result, quiet: true };
      }
      return {
        label,
        text: dotted(
          result,
          ...critic,
          ...(join.check === "unverified" ? [NO_CHECK] : []),
          "Push or open a PR if the user asked for one; otherwise tell them it's ready."
        ),
      };
    },
    red: (state, event) => {
      const join = joinIn(event);
      const round = `OMH ✗ round ${state.attempts.fix} of ${maxRounds}`;
      const head = dotted(round, ...verdicts(state, join));
      const evidence = [
        ...(join.check === "fail" ? [tailOf(receiptOn(state, join.tree), FAILURE_LINES)] : []),
        ...(join.critic === "fix" ? blockingOf(state) : []),
      ];
      const close = "Fix these, or tell the user why not.";
      return { label: head, text: [head, ...evidence, close].join("\n\n") };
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
    diagnosing: (state) => {
      const spent = state.attempts.fix >= maxRounds;
      const why = spent ? "Fix rounds spent" : "The same failure came back";
      const said = `${why}: the Critic is diagnosing`;
      return { label: `OMH ▸ ${said}`, text: `${said}.` };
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
    // Only `flags.escalate` brings a diagnosis, so with none there is nothing to say of it.
    const { fix, diagnosed } = state.attempts;
    const receipt = state.lastJoin && receiptOn(state, state.lastJoin.tree);
    const evidence =
      receipt && receipt.exit !== 0
        ? [`${outcomeOf(receipt)}:`, tailOf(receipt, ASKED_TAIL_LINES)]
        : blockingOf(state);
    return {
      text: [
        `Still red after ${plural(fix, "fix round")}${diagnosed ? ", and the one diagnosis is spent" : ""}.`,
        ...evidence,
        `Keep fixing allows up to ${plural(maxRounds, "more round")}, fewer if a failure repeats` +
          `${diagnosed ? ", and no second diagnosis" : ""}.`,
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

/** A line per blocking defect, as `path:line why`. */
export const blockingLines = (review: Review): string[] =>
  review.defects
    .filter((defect) => defect.severity === "blocking")
    .map(({ path, line, why }) => `${path}:${line} ${oneLine(why)}`);

/**
 * The Conductor's prompt leaves the last check to OMH, so with none to run, OMH hands it back. The
 * prompt says so too, but as the project was when OMH started, and a model can pass over a line.
 */
const NO_CHECK =
  "Run the project's own check now if it has one you haven't run. Tell the user OMH ran none: to " +
  "add one, they set OMH's `check` option, or name the command in a Checks section of AGENTS.md";

/** The check's result, then the Critic's when it ran. */
function verdicts(state: QuestState, join: Join): [check: string, ...critic: string[]] {
  const check = checkResult(state, join);
  if (join.critic === "skipped") return [check];
  if (join.critic === "error") return [check, "Critic: no verdict"];
  const defects = state.reviews.at(-1)?.defects ?? [];
  const blocking = defects.filter((defect) => defect.severity === "blocking").length;
  if (join.critic === "fix") return [check, `Critic: fix, ${blocking} blocking`];
  const minor = defects.length - blocking;
  return [check, minor > 0 ? `Critic: ship, ${minor} minor (kept for the PR)` : "Critic: ship"];
}

/** Names the command the result rests on, so a check that OMH read wrong shows at the first stop. */
function checkResult(state: QuestState, join: Join): string {
  if (join.check === "unverified") return `no check found, so ${short(join.tree)} is unverified`;
  const receipt = receiptOn(state, join.tree);
  // A pass whose tree could not be hashed afterwards is recorded for none.
  return receipt ? outcomeOf(receipt) : `the check passed on ${short(join.tree)}`;
}

function outcomeOf({ by, command, exit, tree }: Receipt): string {
  const name = cut(by === "agent" ? checkAlone(command) : command, COMMAND_CHARS);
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

/** The latest review's blocking defects as one block, or none. */
function blockingOf(state: QuestState): string[] {
  const review = state.reviews.at(-1);
  const lines = review ? blockingLines(review) : [];
  if (lines.length === 0) return [];
  const shown = lines.slice(0, DEFECTS_SHOWN).map((line) => `- ${line}`);
  const more = lines.length - shown.length;
  return [["Blocking:", ...shown, ...(more > 0 ? [`+${more} more`] : [])].join("\n")];
}

const dotted = (...all: string[]) => all.join(" · ");
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** `52s` or `1m52s`. */
function duration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1_000));
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes}m${seconds % 60}s` : `${seconds}s`;
}
