// Splits text the host check read from a file that a process may still be appending to.

/**
 * The whole lines of `text`. Linux can show one append in part, up to a 4 KiB page edge (macOS
 * doesn't), so whatever follows the last newline is left for the next read.
 */
export function wholeLines(text: string): string[] {
  return text
    .slice(0, text.lastIndexOf("\n") + 1)
    .split("\n")
    .filter(Boolean);
}

/**
 * One JSON value a line. A whole line that isn't JSON is a bug in the writer, so it throws, and
 * quotes the line: on CI the file is gone with the runner.
 */
export function jsonLines<T>(text: string): T[] {
  return wholeLines(text).map((line) => {
    try {
      return JSON.parse(line) as T;
    } catch (cause) {
      throw new Error(`a line is not JSON: ${line.slice(0, 300)}`, { cause });
    }
  });
}
