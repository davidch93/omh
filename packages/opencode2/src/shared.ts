import type { Release } from "@omh/core";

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
