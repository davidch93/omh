// A review's defects in words, and the notice of a review that does not hold the push. Pure. The
// refusal over one that does is the ship guard's (`ship/verdict.ts`).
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
 * fail, and the user say no, so the text never says that the push went out. A review with no defect
 * has nothing to say.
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
  if (review.verdict === "fix" || minor.length === 0) return undefined;
  const found = nothingBlocking(review);
  return {
    label: `OMH ✓ the Critic read ${commit} and found ${found}`,
    text:
      `OMH: the Critic read the commit you're pushing and found ${found}:\n${bullets(minor)}\n\n` +
      "Tell the user about them, and fix none unless they ask: OMH reviews a quest once, so " +
      "nothing would review the fix.",
  };
}
