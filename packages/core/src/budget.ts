// The Time-Turner's bookkeeping (#59): the host reports what each session has spent so far, and the
// quest books its own share, with a `request` row for each report. The limits, the warning and the
// stop are #26's.
import { NOTHING_SPENT, type QuestState, type UsageTotals } from "./graph/quest";
import type { OmhModule } from "./runtime/module";
import type { TraceEntry } from "./trace/rows";

export const budget: OmhModule = {
  name: "budget",
  register: ({ host, runner, config, trace, now }) =>
    host.onUsage(async ({ session: { id, parentID }, ...totals }) => {
      const ts = now();
      // What a helper spends belongs to its parent's quest.
      const session = parentID ?? id;
      let row: TraceEntry | undefined;
      await runner.update(session, (s) => {
        const spent = since(s.budget.seen[id] ?? NOTHING_SPENT, totals);
        if (spent === undefined) return s;
        const { cacheRead: cache_read, ...rest } = spent;
        row = { kind: "request", ts, session, quest: s.quest, ...rest, cache_read };
        if (id !== session) row.helper = id;
        const seen = { ...s.budget.seen, [id]: totals };
        return booked({ ...s, budget: { ...s.budget, seen } }, id, spent, config.flags.budget);
      });
      if (row !== undefined) await trace.append(row);
    }),
};

/**
 * What `totals` adds to the session's totals last seen. A report that adds no token is a repeat or
 * came late, so it gives nothing, and the next is still measured from the highest seen.
 */
function since(seen: UsageTotals, totals: UsageTotals): UsageTotals | undefined {
  const spent = {
    input: totals.input - seen.input,
    cacheRead: totals.cacheRead - seen.cacheRead,
    output: totals.output - seen.output,
    usd: totals.usd - seen.usd,
  };
  return spent.input + spent.cacheRead + spent.output > 0 ? spent : undefined;
}

/** The steps are the trace's, so they are kept with `metered`, the budget's flag, off too. */
function booked(s: QuestState, by: string, spent: UsageTotals, metered: boolean): QuestState {
  const { budget, stats } = s;
  const tokens = budget.tokens + spent.input + spent.output;
  return {
    ...s,
    budget: metered ? { ...budget, tokens, usd: budget.usd + spent.usd } : budget,
    // A helper's request is no step of the Conductor's.
    stats: by === s.session ? { ...stats, steps: stats.steps + 1 } : stats,
  };
}
