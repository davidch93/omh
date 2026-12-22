// What a node does on entry. Only `verify` acts, the one node that OMH's code runs: notices and
// questions belong to edges, so each matches the route taken.
import type { Effect, Node } from "./types";

export const ENTRY: Readonly<Partial<Record<Node, readonly Effect[]>>> = {
  verify: [{ kind: "verify" }],
};
