// One queue per session: each operation starts once the session's previous one has settled, so
// the runner's reads, updates and dispatches for a session never interleave.

export interface Queues {
  /**
   * Joins `key`'s queue at the call, before any `await`, and settles as `op` does. A failed `op`
   * does not stop the queue. An `op` that awaits another `run` for its own key never settles.
   */
  run<T>(key: string, op: () => Promise<T>): Promise<T>;
  /** Resolves once every queue is empty, counting what is queued meanwhile. */
  drained(): Promise<void>;
}

export function createQueues(): Queues {
  const tails = new Map<string, Promise<void>>();
  return {
    run: (key, op) => {
      const result = (tails.get(key) ?? Promise.resolve()).then(op);
      const tail = result.then(
        () => undefined,
        () => undefined
      );
      tails.set(key, tail);
      // An idle session keeps no entry, so the map holds only the sessions at work.
      void tail.then(() => {
        if (tails.get(key) === tail) tails.delete(key);
      });
      return result;
    },
    drained: async () => {
      while (tails.size > 0) await Promise.all(tails.values());
    },
  };
}
