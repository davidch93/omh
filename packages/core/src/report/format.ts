// The metrics report in words: a Markdown table, ready to post. So it holds numbers and OMH's own
// words, never a command, a path or a session. The one name in it is that of the Critic's model.
import { plural } from "../text";
import { type QuestFigures, type Report, type Runs, SILENT_MS } from "./report";

/** v0's targets, from the epic (#1). */
const TARGETS = {
  wallMs: 20 * 60_000,
  smallWallMs: 10 * 60_000,
  /** The share of a quest's time. */
  overhead: 0.1,
  requestTokens: 100_000,
  toolCalls: 120,
  firstEditMs: 3 * 60_000,
} as const;

/**
 * A quest whose last review read at most this many changed lines is a small one. Its edit calls don't
 * tell: a model can write a file of any length in one, or through the shell in none.
 */
const SMALL_LINES = 150;
/** The overhead has its target on longer quests: in a shorter one, a second check weighs too much. */
const LONG_MS = 60_000;

const NO_ROWS = "n/a (no rows)";

/** What a review did, by its verdict. */
const REVIEW_DID = { ship: "passed", fix: "refused", error: "failed" } as const;

/** What the report can't know, so nobody reads a number as more than it is. */
const UNSEEN =
  "The trace doesn't show a wait on the Conductor's question tool, on a permission, or after the " +
  "user interrupts the Conductor or closes OpenCode: all count as work, and a long one shows as a " +
  "stretch with no row. A check in `AGENTS.md` other than OMH's leaves no row, whether it ran or " +
  "not. Two check runs that overlap, as when OpenCode moved the first to the background, read as " +
  "one after the other.";

interface Line {
  metric: string;
  /** What the value was taken over. With none, there is no value and nothing to judge. */
  n: number;
  /** One of them. */
  of: string;
  value: string;
  target?: { text: string; met: boolean };
}

export function formatReport(report: Report): string {
  const rows = [
    ["Metric", "Value", "Target", "n"],
    ...[...questLines(report), ...checkLines(report), ...otherLines(report)].map(cellsOf),
  ];
  const widths = [0, 1, 2, 3].map((i) => Math.max(...rows.map((row) => row[i]?.length ?? 0)));
  const [head = "", ...body] = rows.map(
    (row) => `| ${row.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join(" | ")} |`
  );
  const rule = `| ${widths.map((width) => "-".repeat(width)).join(" | ")} |`;
  return [head, rule, ...body, "", UNSEEN].join("\n");
}

function cellsOf({ metric, n, of, value, target }: Line): string[] {
  if (n === 0) return [metric, NO_ROWS, target?.text ?? "", "0"];
  const verdict = target ? `${target.text} ${target.met ? "✓" : "✗"}` : "";
  return [metric, value, verdict, plural(n, of)];
}

function questLines({ quests, faults }: Report): Line[] {
  const finished = quests.filter(isFinished);
  // The medians are over these: a quest that went on with no prompt is a round of the task before it,
  // and would count as a short task of its own.
  const prompted = quests.filter((quest) => quest.round === 0);
  const tasks = prompted.filter(isFinished);
  const changed = tasks.filter((quest) => quest.changed);
  const unchanged = tasks.filter((quest) => !quest.changed);
  // One round after each prompt and several after one prompt call for something else.
  const later = quests.filter((quest) => quest.round > 1).length;
  const small = changed.filter(({ lines }) => lines !== undefined && lines <= SMALL_LINES);
  const wallOf = (quest: Finished) => quest.wallMs;
  // Where OMH had nothing to check it cost nothing, and those quests would hide what it cost in the
  // others. With no time of its own, such as one that only waited, a quest has no share to give.
  const timed = tasks.filter((quest) => quest.guarded && quest.wallMs > 0);
  const shareOf = (quest: Finished) => quest.overheadMs / quest.wallMs;
  const long = timed.filter((quest) => quest.wallMs > LONG_MS);
  const firstEdits = prompted.flatMap(({ firstEditMs }) => firstEditMs ?? []);
  const outcomes = Map.groupBy(quests, (quest) => quest.outcome);
  const silences = finished.flatMap((quest) => quest.silentMs);
  const faultCount = sum([...faults.values()]);
  return [
    {
      metric: "How the quests ended",
      n: quests.length,
      of: "quest",
      value: listed(outcomes, (ended) => ended.length),
    },
    {
      metric: "Quests that went on after another, with no prompt",
      n: quests.length,
      of: "quest",
      value: `${quests.length - prompted.length}${later > 0 ? `, ${later} in a second round or later` : ""}`,
    },
    medianLine("Wall clock of a quest that changed something, median", changed.map(wallOf), {
      format: duration,
      most: TARGETS.wallMs,
    }),
    medianLine(`The same, with at most ${SMALL_LINES} changed lines`, small.map(wallOf), {
      format: duration,
      most: TARGETS.smallWallMs,
    }),
    medianLine(
      "Its tool calls, median",
      changed.map((quest) => quest.toolCalls),
      { format: String, most: TARGETS.toolCalls }
    ),
    medianLine("Time to the first edit, median", firstEdits, {
      format: duration,
      most: TARGETS.firstEditMs,
    }),
    medianLine("Wall clock of a quest that changed nothing, median", unchanged.map(wallOf), {
      format: duration,
    }),
    {
      metric: `Stretches over ${duration(SILENT_MS)} with no row to explain them`,
      n: finished.length,
      of: "quest",
      value: totalOf({ count: silences.length, ms: sum(silences) }),
    },
    {
      metric: "Quests that sent a subagent, such as a Scout",
      n: quests.length,
      of: "quest",
      value: String(quests.filter((quest) => quest.helped).length),
    },
    medianLine("OMH's overhead where it had work to check, median", timed.map(shareOf), {
      format: percent,
    }),
    medianLine("The same, quests over a minute", long.map(shareOf), {
      format: percent,
      most: TARGETS.overhead,
    }),
    {
      metric: "Faults",
      n: quests.length,
      of: "quest",
      value: faultCount === 0 ? "0" : listed(faults, String),
      target: { text: "0", met: faultCount === 0 },
    },
  ];
}

function checkLines({ stops, checks, repeated }: Report): Line[] {
  const timeOf = ({ count, ms }: Runs) => ({
    n: count,
    of: "run",
    value: `${duration(ms / count)} a run`,
  });
  const waited = duration(repeated.waitedMs);
  return [
    {
      metric: "Stops where OMH found the check red",
      n: stops.verified,
      of: "stop",
      value: String(stops.red),
    },
    { metric: "Check runs by the Conductor, mean time", ...timeOf(checks.agent) },
    { metric: "Check runs by OMH, mean time", ...timeOf(checks.omh) },
    {
      metric: "Check runs by OMH that repeated the Conductor's",
      n: checks.omh.count,
      of: "run",
      value: repeated.count === 0 ? "0" : `${totalOf(repeated)}, ${waited} waited for`,
      // As printed: a run may outlast its review by milliseconds, and `0 s` can't miss a target of 0 s.
      target: { text: "0 s waited for", met: waited === duration(0) },
    },
  ];
}

function otherLines(report: Report): Line[] {
  const { commits, unread, overruled, guard, requests } = report;
  const { sent, checked, allowed, unexplained } = commits;
  const large = nearestRank(
    requests.map(({ tokens }) => tokens),
    0.9
  );
  const over = requests.filter(({ tokens }) => tokens >= TARGETS.requestTokens);
  const inherited = over.filter(({ began }) => began >= TARGETS.requestTokens).length;
  return [
    {
      metric: "Commits sent out on OMH's pass",
      n: sent,
      of: "commit",
      value: String(checked),
    },
    {
      metric: "Commits sent out with no passing check",
      n: sent,
      of: "commit",
      value: `${allowed + unexplained}${allowed > 0 ? `, ${allowed} on the user's yes` : ""}`,
      target: { text: "0 without a yes", met: unexplained === 0 },
    },
    {
      metric: "Commits sent out that no review had read",
      n: sent,
      of: "commit",
      value: [
        unread.commits,
        ...[...unread.after].map(
          ([verdict, n]) => `${n} after a review that ${REVIEW_DID[verdict]}`
        ),
      ].join(", "),
    },
    {
      metric: "Commits sent out over a review that refused them",
      n: sent,
      of: "commit",
      value: String(overruled),
    },
    {
      metric: "What the ship guard refused or asked, by rule",
      n: guard.seen,
      of: "push or PR command",
      value: [
        listed(guard.rules, ({ refused, asked }) => `${refused} refused, ${asked} asked`),
        ...(guard.interrupted > 0 ? [`${guard.interrupted} interrupted during the review`] : []),
      ].join("; "),
    },
    ...reviewLines(report),
    {
      metric: "Size of a model request, p90",
      n: requests.length,
      of: "request",
      value: kiloTokens(large),
      target: { text: "< 100 K", met: large < TARGETS.requestTokens },
    },
    {
      metric: "Requests of 100 K tokens or more",
      n: requests.length,
      of: "request",
      value: `${over.length}${inherited > 0 ? `, ${inherited} in a quest that began there` : ""}`,
    },
  ];
}

/** A line per model, also with one alone: a week on another model is another report to compare with. */
function reviewLines({ reviews }: Report): Line[] {
  const lineOf = (which: string, n: number, value: string): Line => {
    return { metric: `Reviews by the Critic ${which}, mean time`, n, of: "review", value };
  };
  if (reviews.size === 0) return [lineOf("before a push", 0, "")];
  return [...reviews].map(([model = "a model that the trace doesn't name", own]) =>
    lineOf(
      `on ${model}`,
      own.count,
      [
        `${duration(own.ms / own.count)} a review`,
        ...(own.requests.length > 0
          ? [`${plural(median(own.requests), "request")} at the median`]
          : []),
        `${own.refused} refused the push`,
        `${own.overruled} overruled by the user`,
        `${own.failed} never came back`,
      ].join(", ")
    )
  );
}

type Finished = QuestFigures & { wallMs: number };
const isFinished = (quest: QuestFigures): quest is Finished => quest.wallMs !== undefined;

interface MedianOptions {
  format: (value: number) => string;
  /** The target: the median is at most this. */
  most?: number;
}

/** Over one value per quest. */
function medianLine(metric: string, values: number[], { format, most }: MedianOptions): Line {
  const value = median(values);
  const line: Line = { metric, n: values.length, of: "quest", value: format(value) };
  if (most !== undefined) line.target = { text: `≤ ${format(most)}`, met: value <= most };
  return line;
}

/** `NaN` for no values, which `cellsOf` never prints. */
function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const [low = Number.NaN, high = low] = sorted.slice((sorted.length - 1) >> 1);
  return sorted.length % 2 === 0 ? (low + high) / 2 : low;
}

function nearestRank(values: readonly number[], quantile: number): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * quantile) - 1] ?? Number.NaN;
}

/** `name: value` for each entry, or `none`. */
function listed<V>(entries: ReadonlyMap<string, V>, format: (value: V) => string | number) {
  return [...entries].map(([name, value]) => `${name}: ${format(value)}`).join("; ") || "none";
}

const totalOf = ({ count, ms }: Runs) => (count === 0 ? "0" : `${count}, ${duration(ms)} in all`);
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const percent = (share: number) => `${Number((share * 100).toFixed(1))}%`;
const kiloTokens = (count: number) => `${(count / 1_000).toFixed(1)} K tokens`;

/** Seconds under a minute, else minutes. */
const duration = (ms: number) =>
  ms < 60_000 ? `${Math.round(ms / 1_000)} s` : `${Number((ms / 60_000).toFixed(1))} min`;
