// The meter (#59): the host reports what each session has spent so far, and the quest books its own
// share, with a `request` row for each report. It sets no limit.
import { NOTHING_SPENT, type QuestState, type UsageTotals } from "./graph/quest";
import type { OmhModule } from "./runtime/module";
import type { TraceEntry } from "./trace/rows";

export const budget: OmhModule = {
  name: "budget",
  register: ({ host, runner, trace, now }) =>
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
        return booked({ ...s, budget: { ...s.budget, seen } }, id, spent);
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

function booked(s: QuestState, by: string, spent: UsageTotals): QuestState {
  const { budget, stats } = s;
  const tokens = budget.tokens + spent.input + spent.output;
  return {
    ...s,
    budget: { ...budget, tokens, usd: budget.usd + spent.usd },
    // A helper's request is no step of the Conductor's.
    stats: by === s.session ? { ...stats, steps: stats.steps + 1 } : stats,
  };
}
