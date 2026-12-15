// The Time-Turner's bookkeeping (#59): the host reports what each session has spent so far, and the
// quest books its own share. The limits, the warning and the stop are #26's.
import { QUEST_LIMITS, type QuestState, type UsageTotals } from "./graph/quest";
import type { UsageUpdate } from "./host/types";
import type { OmhModule } from "./runtime/module";

export const budget: OmhModule = {
  name: "budget",
  register: ({ host, runner, config }) =>
    host.onUsage(async (usage) => {
      const { id, parentID } = usage.session;
      // What a helper spends belongs to its parent's quest.
      await runner.update(parentID ?? id, (s) => booked(s, usage, config.flags.budget));
    }),
};

const NOTHING: UsageTotals = { input: 0, cacheRead: 0, output: 0, usd: 0 };

/**
 * Books what `totals` adds to the session's totals last seen. A report that adds no token is a
 * repeat or came late: it books nothing, and the next is still measured from the highest seen. The
 * stats are the trace's, so they are kept with `metered`, the budget's flag, off too.
 */
function booked(s: QuestState, { session, ...totals }: UsageUpdate, metered: boolean): QuestState {
  const seen = s.budget.seen[session.id] ?? NOTHING;
  const added = {
    input: totals.input - seen.input,
    cacheRead: totals.cacheRead - seen.cacheRead,
    output: totals.output - seen.output,
    usd: totals.usd - seen.usd,
  };
  if (added.input + added.cacheRead + added.output <= 0) return s;
  const budget = { ...s.budget, seen: { ...s.budget.seen, [session.id]: totals } };
  if (metered) {
    budget.tokens += added.input + added.output;
    budget.usd += added.usd;
  }
  // The stats count the Conductor's requests, not a helper's.
  if (session.id !== s.session) return { ...s, budget };
  const inputTokens = [...s.stats.inputTokens, added.input + added.cacheRead];
  const stats = {
    ...s.stats,
    steps: s.stats.steps + 1,
    inputTokens: inputTokens.slice(-QUEST_LIMITS.inputTokenSamples),
  };
  return { ...s, budget, stats };
}
