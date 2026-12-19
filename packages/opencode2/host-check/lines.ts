// Reads the files the host check shares with a process still writing to them.

/**
 * The whole lines of `text`: whatever follows the last newline is a row still being appended, and
 * the next read gets it whole.
 */
export function wholeLines(text: string): string[] {
  return text
    .slice(0, text.lastIndexOf("\n") + 1)
    .split("\n")
    .filter(Boolean);
}

/** One JSON value a line. A whole line that isn't JSON throws: that is a bug in the writer. */
export function jsonLines<T>(text: string): T[] {
  return wholeLines(text).map((line) => JSON.parse(line) as T);
}
