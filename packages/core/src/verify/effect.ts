// The `verify` effect: the project's check on a stop's tree, as the join that the graph routes on.
import { createHash } from "node:crypto";
import type { Ensured, EnsureReceipt } from "../gate/own-run";
import type { Receipt } from "../graph/quest";
import type { Join } from "../graph/types";
import type { RunnerParts } from "../runtime/module";
import { stopIn } from "./notices";

/** Runs inside the stop that entered `verify`, under its signal. The runner dispatches the join. */
export function createVerify(ensureReceipt: EnsureReceipt): RunnerParts["effects"]["verify"] {
  return async (ctx) => {
    const { tree } = stopIn(ctx.event);
    return joinOf(tree, await ensureReceipt(ctx.state, tree, ctx));
  };
}

/**
 * The join of a stop on `tree`. It names the tree its receipt speaks for: a check that fixes files
 * and passes leaves another tree than the stop's, and a join on the stop's would have the next stop
 * verify and announce the fixed one again. A pass that is no receipt, since something else `moved` the
 * tree, is a pass here for the same reason, and the ship guard stands between it and a push. `aborted`
 * reads as `unverified`, since the runner drops the join of an aborted stop.
 */
export function joinOf(tree: string, ensured: Ensured): Join {
  if (ensured.kind === "moved") return { tree: ensured.tree, check: "pass", ranCheck: true };
  const receipt = ensured.kind === "receipt" ? ensured.receipt : undefined;
  const join: Join = {
    tree: receipt?.tree ?? tree,
    check: checkOf(receipt),
    ranCheck: ensured.kind === "receipt" && ensured.ran,
  };
  if (ensured.kind === "refused") return { ...join, refusedCheck: ensured.check };
  if (ensured.kind === "unverified") return { ...join, noCheck: ensured.noCheck };
  const failing = join.check === "fail" ? receipt?.tail : undefined;
  return failing === undefined ? join : { ...join, failure: failureSignature(failing) };
}

function checkOf(receipt: Receipt | undefined): Join["check"] {
  if (receipt === undefined) return "unverified";
  return receipt.exit === 0 ? "pass" : "fail";
}

/** Durations as test runners print them: `1.52s`, `340 ms`, `00:01:52`. */
const DURATIONS =
  /\b\d+(?:\.\d+)?[ \t]?(?:ns|µs|us|ms|s|sec|m|min|h)\b|\b\d+(?::\d{2}){1,2}(?:\.\d+)?\b/g;
const HEX_RUNS = /\b[0-9a-f]{7,}\b/gi;

/**
 * What stays the same between two runs that fail the same way: the output's last 20 lines, with
 * durations, then hex runs such as hashes, then every other digit stripped, hashed. In that order,
 * since stripping digits first would break the other two. The graph compares it to see progress.
 */
export function failureSignature(tail: string): string {
  const stripped = tail.replace(DURATIONS, "").replace(HEX_RUNS, "").replace(/\d+/g, "");
  const lines = stripped
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line !== "")
    .slice(-20);
  return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
}
