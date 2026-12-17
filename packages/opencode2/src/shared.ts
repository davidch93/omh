import type { Release } from "@omh/core";

/** On every notice and question OMH puts in a session, so they can be told from another plugin's. */
export const METADATA = { source: "omh" } as const;

/** `fn` runs on the first call only; every later call resolves once that run has. */
export function once(fn: () => Promise<void>): Release {
  let ran: Promise<void> | undefined;
  return () => {
    ran ??= fn();
    return ran;
  };
}

/**
 * A host registration held while anything needs it: `open` runs at the first acquire, and its
 * release once the last acquirer has released. So the plugin's stop, which releases every
 * registration, leaves nothing of the adapter behind, and a reload starts with one of each.
 */
export function shared(open: () => Promise<Release>): () => Promise<Release> {
  let holders = 0;
  let opened: Promise<Release> | undefined;
  return async () => {
    holders += 1;
    const current = opened ?? open();
    opened = current;
    try {
      await current;
    } catch (error) {
      holders -= 1;
      if (opened === current) opened = undefined;
      throw error;
    }
    return once(async () => {
      holders -= 1;
      if (holders > 0 || opened !== current) return;
      opened = undefined;
      await (await current)();
    });
  };
}

/** A host registration as OMH holds it: disposing it is its release, which runs once. */
export async function released(registration: PromiseLike<{ dispose(): Promise<void> }>) {
  const held = await registration;
  return once(() => held.dispose());
}

/** Members kept in the order they were added, each while `hold` holds what serves them. */
export interface FanOut<F> {
  /** Adds `fn` and holds; the release removes `fn`, then lets go. A failed hold removes it too. */
  add(fn: F): Promise<Release>;
  hold(): Promise<Release>;
  /** The members now: one added meanwhile waits for the next round. */
  list(): F[];
  readonly size: number;
}

/** A shared registration, `open`, that serves a set of members, such as a hook's handlers. */
export function fanOut<F>(open: () => Promise<Release>): FanOut<F> {
  const members = new Set<F>();
  const hold = shared(open);
  return {
    add: async (fn) => {
      members.add(fn);
      try {
        const release = await hold();
        return once(async () => {
          members.delete(fn);
          await release();
        });
      } catch (error) {
        members.delete(fn);
        throw error;
      }
    },
    hold,
    list: () => [...members],
    get size() {
      return members.size;
    },
  };
}

/** Sets `key` as the newest entry, and drops the oldest once `map` holds more than `limit`. */
export function remember<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size <= limit) return;
  const [oldest] = map.keys();
  if (oldest !== undefined) map.delete(oldest);
}

/** Holds `first`, then `second`; releases them in reverse, and `first` alone if `second` fails. */
export async function both(
  first: () => Promise<Release>,
  second: () => Promise<Release>
): Promise<Release> {
  const one = await first();
  try {
    const two = await second();
    return once(async () => {
      await two();
      await one();
    });
  } catch (error) {
    await one();
    throw error;
  }
}
