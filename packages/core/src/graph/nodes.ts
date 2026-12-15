// What a node does on entry. Only the code nodes act: notices and questions belong to edges, so
// each matches the route taken.
import type { Config } from "../config";
import { reviewDue } from "./guards";
import type { QuestState } from "./quest";
import type { Effect, Event, Node } from "./types";

/** Given the state after the transition and the event that entered the node. */
type Entry = (s: QuestState, event: Event, cfg: Config) => Effect[];

export const ENTRY: Readonly<Partial<Record<Node, Entry>>> = {
  verify: (s, event, cfg) => [
    { kind: "verify", critic: event.on === "idle" && reviewDue(s, event.stop, cfg) },
  ],
  diagnose: () => [{ kind: "diagnose" }],
};
