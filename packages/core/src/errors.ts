// Reading a caught value, which can be anything, for code that returns a failure as a value.

/** For a reason that people read: the message alone. */
export const messageOf = (failure: unknown): string =>
  failure instanceof Error ? failure.message : String(failure);

/** A file or directory that is not there. */
export const isMissing = (failure: unknown): boolean =>
  typeof failure === "object" && failure !== null && "code" in failure && failure.code === "ENOENT";
