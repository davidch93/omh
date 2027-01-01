// The metrics report (#28): what the trace says of v0's targets (#1), as `bun run omh:report` prints
// it. Pure: `scripts/report.ts` reads the rows, and `format.ts` words the result.
import type { RowOf, TraceRow } from "../trace/rows";

type Rule = NonNullable<RowOf<"ship">["rule"]>;

/** A quest: the rows of one that has a `start` row. */
export interface QuestFigures {
  /**
   * `ready` also when no row closed it there, as when the user opened a new session. `unfinished`:
   * given up before that, or still open.
   */
  outcome: RowOf<"done">["outcome"] | "unfinished";
  /**
   * A transition, or a push that went out, names a tree other than the one it started on. The push
   * counts for a quest that works in another worktree, or goes back to its first branch, and so stops
   * on the tree it started on. The move into `done` doesn't: after a pull its tree is another one, with
   * no work of the quest's in it (#165).
   */
  changed: boolean;
  /** It changed something or pushed. In any other, such as a question, OMH had nothing to check. */
  guarded: boolean;
  /** It sent a subagent, such as a Scout. The Critic, which OMH sends, is not one. */
  helped: boolean;
  /** 0 for one that a prompt started. Else its place among those that went on since the last prompt. */
  round: number;
  /** To the end of its work, the waits on the user left out. An unfinished quest has none. */
  wallMs?: number;
  /**
   * What OMH cost it and found nothing with. For a quest left at `ready`, the reply to its `green`
   * counts too, though `wallMs` ends before it.
   */
  overheadMs: number;
  /** Each stretch of `wallMs` over `SILENT_MS` with no row to say what took the time. */
  silentMs: number[];
  toolCalls: number;
  /**
   * The changed lines that its last review read: after a fix, that is the whole change again. Absent
   * with no review, when git failed, and in an older trace.
   */
  lines?: number;
  /** Absent when no edit tool ran: an edit made through the shell leaves none. */
  firstEditMs?: number;
}

/** Longer than a model takes to write one reply, so something else went on. */
export const SILENT_MS = 5 * 60_000;

export interface Runs {
  count: number;
  ms: number;
}

/** The reviews that ran on one model. */
export interface ModelReviews extends Runs {
  /** Those that found a blocking defect. */
  refused: number;
  /** Those of `refused` whose commit the user then let out. */
  overruled: number;
  /** Those that never came back, so they neither refused nor passed. */
  failed: number;
  /** The model requests of each review whose helper the trace can tell. */
  requests: number[];
}

/** The size, in tokens, of a model request's prompt. */
interface RequestSize {
  tokens: number;
  /** The same for its quest's first request: what the session already held when the quest began. */
  began: number;
}

export interface Report {
  quests: QuestFigures[];
  /** The stops OMH verified, and those of them it found red. */
  stops: { verified: number; red: number };
  /** Every run of the check, whether it gave a receipt or not. */
  checks: Record<RowOf<"receipt">["by"], Runs>;
  /**
   * OMH's runs that repeated one of the Conductor's (`repeats`). `waitedMs`: the part of them that no
   * review of their quest covers. A push waits for its review anyway, so only that part cost time.
   */
  repeated: Runs & { waitedMs: number };
  /**
   * One per quest and tree that a push or a PR sent out. `checked`: on OMH's pass, also when the user
   * had to say yes over a review. `allowed`: with no pass, on the user's yes or their word that the
   * project has no check. `unexplained`: with neither, which only a bug in the guard can give.
   */
  commits: { sent: number; checked: number; allowed: number; unexplained: number };
  /**
   * Those of `commits.sent` that no review in their session had read by then. `after`: for each whose
   * quest had a review before it, the verdict of the last one, since each calls for something else
   * (`docs/reference/report.md`).
   */
  unread: { commits: number; after: Map<RowOf<"review">["verdict"], number> };
  /** Those of `commits.sent` that a review had refused and the user let out. */
  overruled: number;
  /** Each request in the quests' own sessions. */
  requests: RequestSize[];
  /**
   * The push and PR commands the guard saw, and how often each rule refused or asked. `interrupted`:
   * those that the user stopped during their review, which no rule refused.
   */
  guard: {
    seen: number;
    interrupted: number;
    rules: Map<Rule, { refused: number; asked: number }>;
  };
  /** The Critic's, each before a push, by `modelOf` its row. */
  reviews: Map<string | undefined, ModelReviews>;
  faults: Map<RowOf<"fault">["during"], number>;
}

/** Over the quests that started at or after `since`, in epoch ms. */
export function report(rows: readonly TraceRow[], { since = 0 }: { since?: number } = {}): Report {
  const quests = questsIn(rows).filter(({ start }) => start.ts >= since);
  const own = quests.flatMap((quest) => quest.rows);
  const passed = passesIn(rows);
  const blocked = blocksIn(rows);
  const receipts = only(own, "receipt");
  const joins = only(own, "transition").filter((r) => r.from === "verify" && r.on === "joined");
  return {
    quests: quests.map((quest) => figuresOf(quest, passed)),
    stops: { verified: joins.length, red: joins.filter((r) => !isGreen(r)).length },
    checks: {
      agent: runsOf(receipts.filter((r) => r.by === "agent")),
      omh: runsOf(receipts.filter((r) => r.by === "omh")),
    },
    repeated: repeatedIn(quests),
    commits: commitsIn(quests, passed),
    unread: unreadIn(quests, readsIn(rows)),
    overruled: overruledIn(quests, blocked),
    requests: quests.flatMap(requestsIn),
    guard: guardIn(only(own, "ship"), blocked),
    reviews: reviewsIn(own),
    faults: tally(only(own, "fault").map((r) => r.during)),
  };
}

interface Quest {
  start: RowOf<"start">;
  /** As in its `QuestFigures`. */
  round: number;
  /** In the order they happened: a file can hold a row before an earlier one. */
  rows: TraceRow[];
}

function questsIn(rows: readonly TraceRow[]): Quest[] {
  const quests: Quest[] = [];
  for (const session of Map.groupBy(rows, (row) => row.session).values()) {
    const inOrder = session.toSorted((a, b) => a.ts - b.ts);
    const starts = only(inOrder, "start");
    let round = 0;
    for (const own of Map.groupBy(inOrder, (row) => questOf(row, starts)).values()) {
      const [start] = only(own, "start");
      if (start === undefined) continue;
      // The row's number can be higher, since work after a green in the same quest spends a round too.
      round = start.round === undefined ? 0 : Math.min(round + 1, start.round);
      quests.push({ start, round, rows: own });
    }
  }
  return quests;
}

/**
 * The number of the quest a row is about. A prompt typed at `ready` starts the next quest, which
 * opens only once its work begins (`runtime/runner.ts`), so until then the requests and the check
 * runs name the quest before.
 */
function questOf(row: TraceRow, starts: readonly RowOf<"start">[]): number {
  if (row.kind !== "request" && row.kind !== "receipt") return row.quest;
  return starts.findLast((start) => start.ts <= row.ts)?.quest ?? row.quest;
}

function figuresOf({ start, round, rows }: Quest, passed: HadBy): QuestFigures {
  const [done] = only(rows, "done");
  const transitions = only(rows, "transition");
  const last = transitions.at(-1);
  const totals = done ?? last;
  const waits = waitsIn(rows);
  const moves = transitions.filter((move) => move.to !== "done");
  const changed = [...moves, ...only(rows, "ship").filter(wentOut)].some(
    (r) => r.tree !== undefined && r.tree !== start.tree
  );
  const figures: QuestFigures = {
    outcome: done?.outcome ?? (last?.to === "ready" ? "ready" : "unfinished"),
    changed,
    guarded: changed || only(rows, "ship").length > 0,
    helped: helpersIn(rows) > only(rows, "review").length,
    round,
    // A cost that overlaps another, or a wait, counts once.
    overheadMs: covered([...costsIn(rows, passed), ...waits]) - covered(waits),
    silentMs: [],
    toolCalls: totals?.tool_calls ?? 0,
  };
  const lines = only(rows, "review").at(-1)?.lines;
  if (lines !== undefined) figures.lines = lines;
  const end = done ? start.ts + done.wall_ms : last?.to === "ready" ? last.ts : undefined;
  if (end !== undefined) {
    // A quest closed at `ready` ended there, so what it waited for later isn't in its time.
    const within = waits.filter((wait) => wait.from < end);
    figures.wallMs = end - start.ts - covered(within);
    figures.silentMs = silencesIn(
      rows.filter((row) => row.ts <= end),
      waits
    );
  }
  if (done?.first_edit_ms !== undefined) figures.firstEditMs = done.first_edit_ms;
  return figures;
}

const wentOut = ({ verdict }: RowOf<"ship">) => verdict === "ok" || verdict === "confirmed";

/** Each review ran in a helper of its own. */
const helpersIn = (rows: readonly TraceRow[]) =>
  new Set(only(rows, "request").flatMap((r) => r.helper ?? [])).size;

function repeatedIn(quests: readonly Quest[]): Report["repeated"] {
  const repeated: RowOf<"receipt">[] = [];
  let waitedMs = 0;
  for (const { rows } of quests) {
    const runs = only(rows, "receipt").filter((run, i, all) => repeats(run, all.slice(0, i)));
    const reviews = only(rows, "review").map(spanOf);
    waitedMs += covered([...runs.map(spanOf), ...reviews]) - covered(reviews);
    repeated.push(...runs);
  }
  return { ...runsOf(repeated), waitedMs };
}

function requestsIn({ rows }: Quest): RequestSize[] {
  const own = only(rows, "request").filter((r) => r.helper === undefined);
  const sizes = own.map((r) => r.input + r.cache_read);
  const [began = 0] = sizes;
  return sizes.map((tokens) => ({ tokens, began }));
}

interface Span {
  from: number;
  to: number;
}

/** The time that at least one span covers. */
function covered(spans: readonly Span[]): number {
  let total = 0;
  let reached = Number.NEGATIVE_INFINITY;
  for (const { from, to } of spans.toSorted((a, b) => a.from - b.from)) {
    total += Math.max(0, to - Math.max(from, reached));
    reached = Math.max(reached, to);
  }
  return total;
}

/** Where the Conductor or OMH is at work, so a prompt can come in the middle of it. */
const AT_WORK: ReadonlySet<string> = new Set(["build", "verify"]);

/** The quest's waits on the user, each from its row just before the user's answer. */
function waitsIn(rows: readonly TraceRow[]): Span[] {
  const waits: Span[] = [];
  /** The run is known to have ended where the quest is `AT_WORK`. */
  let halted = false;
  rows.forEach((row, i) => {
    const before = rows[i - 1];
    if (before !== undefined && endsWait(row, halted)) waits.push({ from: before.ts, to: row.ts });
    if (row.kind === "prompt") halted = false;
    if (row.kind === "transition") halted = isHalt(row);
    if (row.kind === "fault") halted = true;
  });
  return waits;
}

function endsWait(row: TraceRow, halted: boolean): boolean {
  if (row.kind === "prompt") return halted || !AT_WORK.has(row.node);
  if (row.kind === "ship") return row.verdict === "confirmed" || row.verdict === "declined";
  // After a fault no run is left to interrupt: it is a restart's, right before the user's prompt.
  if (row.kind === "transition" && row.on === "interrupted") return halted;
  return row.kind === "transition" && row.on === "answered";
}

/** The gaps between rows that are no wait the trace knows, less the run that the later row reports. */
function silencesIn(rows: readonly TraceRow[], waits: readonly Span[]): number[] {
  return rows.flatMap((row, i) => {
    const before = rows[i - 1];
    if (before === undefined || waits.some((wait) => wait.from === before.ts)) return [];
    const silent = row.ts - before.ts - ("ms" in row ? row.ms : 0);
    return silent > SILENT_MS ? [silent] : [];
  });
}

/** A stop on a tree OMH had already judged, or the user's interrupt. */
const isHalt = ({ on, to }: RowOf<"transition">) =>
  to === "build" && (on === "idle" || on === "interrupted");

/**
 * Where OMH took time and found nothing: its own pass on a tree the Conductor had run the check on,
 * counted or not, the Conductor's reply to a `green`, and the way round a push it refused until the
 * Conductor does a step first. A first run of the check, or one that fails, is work. A review counts
 * whatever it found (#20), since nobody would wait for one without OMH.
 */
function costsIn(rows: readonly TraceRow[], passed: HadBy): Span[] {
  const costs = rows.flatMap((row, i) => {
    const [before, after] = [rows.slice(0, i), rows.slice(i + 1)];
    if (row.kind === "receipt") {
      const wasted = repeats(row, before) && row.exit === 0;
      return wasted ? [spanOf(row)] : [];
    }
    let next: TraceRow | undefined;
    if (row.kind === "transition" && row.to === "ready") next = replyTo(row, before, after, passed);
    if (row.kind === "ship" && row.verdict === "refused" && SENT_ROUND.has(row.rule)) {
      next = only(after, "ship")[0];
    }
    return next ? [{ from: row.ts, to: next.ts }] : [];
  });
  return [...costs, ...only(rows, "review").map(spanOf)];
}

/** A run's row is written as it ends. */
const spanOf = ({ ts, ms }: RowOf<"receipt" | "review">): Span => ({ from: ts - ms, to: ts });

/** Whether OMH ran the check on a tree that the Conductor had run it on, counted or not. */
const repeats = (run: RowOf<"receipt">, before: readonly TraceRow[]) =>
  run.by === "omh" && only(before, "receipt").some((r) => r.by === "agent" && r.tree === run.tree);

/** The rules whose refusal sends the Conductor to do a step first, and then push again. */
const SENT_ROUND: ReadonlySet<Rule | undefined> = new Set([
  "no-receipt",
  "commit-first",
  "other-commit",
  "unreadable",
  "elsewhere",
]);

/**
 * The Conductor's reply to the `green` that moved the quest to `ready`. A pass from before the stop
 * gives a quiet one, which asks for none (`verify/notices.ts`): a request after it is another
 * agent's, when the user switched to one.
 */
function replyTo(
  ready: RowOf<"transition">,
  before: TraceRow[],
  after: TraceRow[],
  passed: HadBy
): TraceRow | undefined {
  const stop = only(before, "transition").at(-1);
  if (stop !== undefined && passed(ready, stop.ts)) return undefined;
  const next = after.find((r) => r.kind === "prompt" || (r.kind === "request" && !r.helper));
  return next?.kind === "request" ? next : undefined;
}

/** Whether the tree had a pass, or a review, by `at`. OMH keeps both per session, across quests. */
type HadBy = (on: { session: string; tree?: string | undefined }, at: number) => boolean;

const hadBy =
  (rows: readonly RowOf<"receipt" | "review">[]): HadBy =>
  ({ session, tree }, at) =>
    rows.some((r) => r.session === session && r.tree === tree && r.ts <= at);

/** A receipt with exit 0. */
const passesIn = (rows: readonly TraceRow[]) =>
  hadBy(only(rows, "receipt").filter((r) => r.counted && r.exit === 0));

/** A review, whatever it found. One that failed read nothing. */
const readsIn = (rows: readonly TraceRow[]) =>
  hadBy(only(rows, "review").filter((r) => r.verdict !== "error"));

/** A review with a blocking defect, which refused its commit. */
const blocksIn = (rows: readonly TraceRow[]) =>
  hadBy(only(rows, "review").filter((r) => r.verdict === "fix"));

/**
 * The commits a quest sent out, each as the first row that let its tree out: opening its PR says
 * nothing new. With no tree there was no commit to send.
 */
const sentIn = (rows: readonly TraceRow[]): RowOf<"ship">[] =>
  [...Map.groupBy(only(rows, "ship").filter(wentOut), (ship) => ship.tree).values()].flatMap(
    ([first]) => (first?.tree ? [first] : [])
  );

function commitsIn(quests: readonly Quest[], passed: HadBy): Report["commits"] {
  const commits = { sent: 0, checked: 0, allowed: 0, unexplained: 0 };
  for (const { rows } of quests) {
    const sent = new Set(sentIn(rows));
    let saidYes = false;
    for (const ship of only(rows, "ship")) {
      saidYes ||= ship.verdict === "confirmed";
      if (!sent.has(ship)) continue;
      commits.sent++;
      const count = countOf(ship, saidYes, passed);
      if (count !== undefined) commits[count]++;
    }
  }
  return commits;
}

/**
 * The count a commit that went out adds to, besides `sent`. The pass comes before the yes, which may
 * have been to a review's refusal of a commit that passed. An `ok` with no pass after a yes in the same
 * quest adds to none: in an older trace, the line that got the yes could make the commit, and so name
 * another tree.
 */
function countOf(
  ship: RowOf<"ship">,
  saidYes: boolean,
  passed: HadBy
): "checked" | "allowed" | "unexplained" | undefined {
  if (ship.rule === "no-check") return "allowed";
  if (passed(ship, ship.ts)) return "checked";
  if (ship.verdict === "confirmed") return "allowed";
  return saidYes ? undefined : "unexplained";
}

function unreadIn(quests: readonly Quest[], read: HadBy): Report["unread"] {
  const verdicts = quests.flatMap(({ rows }) =>
    sentIn(rows)
      .filter((ship) => !read(ship, ship.ts))
      .map((ship) => only(rows, "review").findLast((review) => review.ts <= ship.ts)?.verdict)
  );
  const after = tally(verdicts.filter((verdict) => verdict !== undefined));
  return { commits: verdicts.length, after };
}

/** Goes by the review, not by the rule: the question may be about a red check, and name the review. */
const overruledIn = (quests: readonly Quest[], blocked: HadBy): number =>
  quests
    .flatMap(({ rows }) => sentIn(rows))
    .filter((ship) => ship.verdict === "confirmed" && blocked(ship, ship.ts)).length;

function guardIn(ships: readonly RowOf<"ship">[], blocked: HadBy): Report["guard"] {
  const rules: Report["guard"]["rules"] = new Map();
  let interrupted = 0;
  for (const ship of ships) {
    const { rule, verdict } = ship;
    // With `ok` the rule says why no pass was needed, and nothing was refused or asked.
    if (rule === undefined || verdict === "ok") continue;
    // Its review was interrupted, and so wrote no row.
    if (rule === "review" && verdict === "refused" && !blocked(ship, ship.ts)) {
      interrupted++;
      continue;
    }
    const { refused, asked } = rules.get(rule) ?? { refused: 0, asked: 0 };
    const refusal = verdict === "refused" ? 1 : 0;
    rules.set(rule, { refused: refused + refusal, asked: asked + 1 - refusal });
  }
  return { seen: ships.length, interrupted, rules };
}

/** Over the rows of all the quests at once: a yes, or a helper's last request, can come in a later one. */
function reviewsIn(rows: readonly TraceRow[]): Report["reviews"] {
  const yeses = only(rows, "ship").filter((ship) => ship.verdict === "confirmed");
  const overruled = ({ session, tree, ts }: RowOf<"review">) =>
    yeses.some((yes) => yes.session === session && yes.tree === tree && yes.ts >= ts);
  const helped = only(rows, "request").filter((request) => request.helper !== undefined);
  const bySession = Map.groupBy(helped, (request) => request.session);
  const byModel: Report["reviews"] = new Map();
  for (const [model, own] of Map.groupBy(only(rows, "review"), modelOf)) {
    const refusals = own.filter((review) => review.verdict === "fix");
    byModel.set(model, {
      ...runsOf(own),
      refused: refusals.length,
      overruled: refusals.filter(overruled).length,
      failed: own.filter((review) => review.verdict === "error").length,
      requests: own.flatMap((r) => requestsOf(r, bySession.get(r.session) ?? []) ?? []),
    });
  }
  return byModel;
}

/**
 * The model that a review ran on, with its effort level if one was set. Without the provider's id: the
 * user picks that name, so it can be their company's, and the report is for posting.
 */
const modelOf = ({ model }: RowOf<"review">) => model?.slice(model.indexOf("/") + 1);

/**
 * How many model requests a review made, of those that helpers made in its session. Its row doesn't
 * name its helper, so that is the one whose first request came while the review ran. `undefined`
 * unless exactly one fits: with a Scout sent beside it, two do.
 */
function requestsOf(
  review: RowOf<"review">,
  requests: readonly RowOf<"request">[]
): number | undefined {
  const { from, to } = spanOf(review);
  const helpers = Map.groupBy(requests, (request) => request.helper);
  const [found, ...others] = [...helpers.values()].filter((own) => {
    const first = Math.min(...own.map((r) => r.ts));
    return from <= first && first <= to;
  });
  return others.length === 0 ? found?.length : undefined;
}

const runsOf = (runs: readonly RowOf<"receipt" | "review">[]): Runs => ({
  count: runs.length,
  ms: runs.reduce((sum, r) => sum + r.ms, 0),
});

/** By its note, not by where it led: up to v0.2.0 a green plan with steps left went to `build`. */
const isGreen = ({ note }: RowOf<"transition">) => note.startsWith("green");

const only = <K extends TraceRow["kind"]>(rows: readonly TraceRow[], kind: K): RowOf<K>[] =>
  rows.filter((row): row is RowOf<K> => row.kind === kind);

function tally<T>(values: readonly T[]): Map<T, number> {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}
