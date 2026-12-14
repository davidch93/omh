// What a node does on entry. Only the code nodes act: notices and questions belong to edges, so
// each matches the route taken.
import type { Config } from "../config";
import { planDone } from "./guards";
import type { QuestState } from "./quest";
import type { Effect, Facts, Node } from "./types";

/** Given the state after the transition and the facts of the event that entered the node. */
type Entry = (s: QuestState, f: Facts, cfg: Config) => Effect[];

export const ENTRY: Readonly<Partial<Record<Node, Entry>>> = {
  // A review is due when the diff needs one that no earlier review covers, once the plan is done.
  verify: (s, f, cfg) => [
    {
      kind: "verify",
      critic: f.stop?.needsReview === true && f.stop.reviewCovers === false && planDone(s, cfg),
    },
  ],
  diagnose: () => [{ kind: "diagnose" }],
};
