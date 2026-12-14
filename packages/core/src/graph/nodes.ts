// What a node does on entry. Only the code nodes act: notices and questions belong to edges, so
// each matches the route taken.
import type { Config } from "../config";
import { planDone } from "./guards";
import type { QuestState } from "./quest";
import type { Effect, Event, Node } from "./types";

/** Given the state after the transition and the event that entered the node. */
type Entry = (s: QuestState, event: Event, cfg: Config) => Effect[];

export const ENTRY: Readonly<Partial<Record<Node, Entry>>> = {
  // A review is due when the diff needs one that no earlier review covers, once the plan is done.
  verify: (s, event, cfg) => {
    const stop = event.on === "idle" ? event.stop : undefined;
    const due = stop?.needsReview === true && stop.reviewCovers === false && planDone(s, cfg);
    return [{ kind: "verify", critic: due }];
  },
  diagnose: () => [{ kind: "diagnose" }],
};
