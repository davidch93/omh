// A review's defects in words, and its notice, which holds the minor ones. Pure. The refusal over the
// blocking ones is the ship guard's (`ship/verdict.ts`).
import { nameOf } from "@omh/assets";
import type { Defect, Review } from "../graph/quest";
import type { Notice } from "../host/types";
import { cut, oneLine, plural, short } from "../text";

const FAILURE_CHARS = 200;

export const defectLine = ({ path, line, why }: Defect): string =>
  `${path}:${line} ${oneLine(why)}`;

/** A line per defect of that severity. */
export const defectLines = ({ defects }: Review, severity: Defect["severity"]): string[] =>
  defects.filter((defect) => defect.severity === severity).map(defectLine);

export const bullets = (lines: readonly string[]): string =>
  lines.map((line) => `- ${line}`).join("\n");

/** What a review that blocks nothing found. */
export function nothingBlocking(review: Review): string {
  const minor = defectLines(review, "minor").length;
  return `nothing that blocks it${minor > 0 ? `, and ${plural(minor, "minor defect")}` : ""}`;
}

/**
 * Posted while the push waits, so its text follows the rules of `ship/notices.ts`: it says that OMH
 * held the push, and never that it went out. Minor defects are always told here, also beside a refusal
 * (#118): the TUI folds a refusal away, and the user sees this label. A refusal is lost, too, when the
 * user interrupts the check that still runs beside a review that is back.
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
  const told = `:\n${bullets(minor)}\n\n${review.fixMinors ? FIX_FIRST : leftToUser(minor.length)}`;
  if (review.verdict === "fix") {
    // The refusal says it all.
    if (minor.length === 0) return undefined;
    const also = plural(minor.length, "minor defect");
    const blocking = plural(defectLines(review, "blocking").length, "blocking defect");
    return {
      label: `OMH ✗ ${read} and found ${blocking} and ${also}`,
      text: `OMH: the Critic also found ${also} in the commit you're pushing${told}`,
    };
  }
  const found = nothingBlocking(review);
  const label = review.fixMinors
    ? `OMH ✗ ${read} and found ${plural(minor.length, "minor defect")} to fix first`
    : `OMH ✓ ${read} and found ${found}`;
  return {
    label,
    text:
      "OMH held this push while the Critic read its commit. The Critic is done, and found " +
      `${found}${minor.length === 0 ? "." : told}`,
  };
}

/** The Conductor judges which, since one can be older than the change or outside the task (#201). */
const FIX_FIRST =
  "Before the push goes out, fix what is worth fixing and within the task. Leave the rest, and tell " +
  "the user what and why.";

const leftToUser = (minor: number) =>
  minor === 1
    ? "Tell the user about it, and don't fix it unless they ask."
    : "Tell the user about them, and fix none unless they ask.";
