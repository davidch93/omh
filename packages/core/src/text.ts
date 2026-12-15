// Text a person or the Conductor reads in a notice, a question or a refusal.

/** A tree's prefix, as OMH shows it. */
export const short = (tree: string): string => tree.slice(0, 7);

export const oneLine = (text: string): string => text.trim().replace(/\s+/g, " ");

/** `text` on one line of at most `max` characters, the last an ellipsis when it is cut. */
export function cut(text: string, max: number): string {
  const chars = [...oneLine(text)];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
}
