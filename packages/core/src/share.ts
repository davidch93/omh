// One run for calls that want the same work at once, such as a push and the PR command sent beside it.

/** Resolves to what `start` gives, or to the result of a run for `key` that is already under way. */
export type Share<T> = (key: string, signal: AbortSignal, start: () => Promise<T>) => Promise<T>;

/**
 * A run ends with the signal of the call that started it, and then gives `aborted`. A call still
 * wanted then starts its own: the stop after an interrupt can come while the interrupted run winds
 * down (#6).
 */
export function createShare<T extends { kind: string }>(): Share<T> {
  const running = new Map<string, Promise<T>>();
  return async (key, signal, start) => {
    for (;;) {
      let run = running.get(key);
      if (run === undefined) {
        run = start().finally(() => running.delete(key));
        running.set(key, run);
      }
      const result = await run;
      if (result.kind !== "aborted" || signal.aborted) return result;
    }
  };
}
