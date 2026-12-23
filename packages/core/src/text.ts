// Text a person or the Conductor reads in a notice, a question or a refusal.

/** The most of the check's command that a label holds. */
export const COMMAND_CHARS = 60;

/** How much of a failing check's output the Conductor reads to fix it. */
export const FAILURE_LINES = 40;

/** A tree's prefix, as OMH shows it. */
export const short = (tree: string): string => tree.slice(0, 7);

/** `text` with a capital first letter, to start a sentence. */
export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export const oneLine = (text: string): string => text.trim().replace(/\s+/g, " ");

/** `text` on one line of at most `max` characters, the last an ellipsis when it is cut. */
export function cut(text: string, max: number): string {
  const chars = [...oneLine(text)];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
}

/** `1 file`, `2 files`. */
export const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The last `count` lines of a command's output, without the blank ones at its end. */
export const lastLines = (output: string, count: number): string =>
  output.trimEnd().split("\n").slice(-count).join("\n");
