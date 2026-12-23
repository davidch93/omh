// A review's defects in words, and its notice, which holds the minor ones. Pure. The refusal over the
// blocking ones is the ship guard's (`ship/verdict.ts`).
import { nameOf } from "@omh/assets";
import type { Defect, Review } from "../graph/quest";
import type { Notice } from "../host/types";
import { cut, oneLine, plural, short } from "../text";

const FAILURE_CHARS = 200;

/** A line per defect of that severity, as `path:line why`. */
export const defectLines = ({ defects }: Review, severity: Defect["severity"]): string[] =>
  defects
    .filter((defect) => defect.severity === severity)
    .map(({ path, line, why }) => `${path}:${line} ${oneLine(why)}`);

export const bullets = (lines: readonly string[]): string =>
  lines.map((line) => `- ${line}`).join("\n");

/** What a review that blocks nothing found. */
export function nothingBlocking(review: Review): string {
  const minor = defectLines(review, "minor").length;
  return `nothing that blocks it${minor > 0 ? `, and ${plural(minor, "minor defect")}` : ""}`;
}

/**
 * Posted while the push waits, so the Conductor reads it with the push's result. The check may still
 * fail, and the user say no, so the text never says that the push went out. It says that OMH held the
 * push, since a small model otherwise takes the review for one that came after it (#135). Minor
 * defects are always told here, also beside a refusal (#118): the TUI folds a refusal away, and the
 * user, who decides on them, sees this label.
 */
export function reviewNotice(review: Review, failure: string | undefined): Notice | undefined {
  const commit = short(review.tree);
  if (review.verdict === "error") {
    const why = cut(failure ?? "no reason given", FAILURE_CHARS);
    return {
      label: `OMH ! no review of ${commit}: ${why}`,
      text:
        `OMH: the Critic's review of the commit you're pushing did not come back: ${why}. The ` +
        "push is judged without it. Tell the user it got no review.",
    };
  }
  const minor = defectLines(review, "minor");
  const read = `${nameOf("critic", "user")} read ${commit}`;
  const told = `${bullets(minor)}\n\n${leftToUser(minor.length)}`;
  if (review.verdict === "fix") {
    // The refusal says it all.
    if (minor.length === 0) return undefined;
    const also = plural(minor.length, "minor defect");
    const blocking = plural(defectLines(review, "blocking").length, "blocking defect");
    return {
      label: `OMH ✗ ${read} and found ${blocking} and ${also}`,
      // It leaves out the reason below, since OMH can review the commit after a refusal.
      text: `OMH: the Critic also found ${also} in the commit you're pushing:\n${told}.`,
    };
  }
  const found = nothingBlocking(review);
  const rest =
    minor.length === 0
      ? "."
      : `:\n${told}: OMH reviews again only after a refusal, so nothing would review the fix.`;
  return {
    label: `OMH ✓ ${read} and found ${found}`,
    text:
      "OMH held this push while the Critic read its commit. The Critic is done, and found " +
      `${found}${rest}`,
  };
}

const leftToUser = (minor: number) =>
  minor === 1
    ? "Tell the user about it, and don't fix it unless they ask"
    : "Tell the user about them, and fix none unless they ask";
