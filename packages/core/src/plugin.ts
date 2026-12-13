import type { Cleanup, ModuleContext, OmhModule } from "./runtime/module";

export type Stop = () => Promise<void>;

export const MODULES: readonly OmhModule[] = [];

/**
 * Registers each module in list order. OpenCode re-runs `setup` on every reload after calling the
 * previous `stop()`, so whatever a module registers, its cleanup must release.
 */
export async function start(modules: readonly OmhModule[] = MODULES): Promise<Stop> {
  const controller = new AbortController();
  const ctx: ModuleContext = { signal: controller.signal };
  const cleanups: Cleanup[] = [];
  let stopped = false;
  const stop: Stop = async () => {
    // Set before anything runs, so a stop() from an abort listener or a cleanup does nothing.
    if (stopped) return;
    stopped = true;
    await release(controller, cleanups);
  };

  for (const mod of modules) {
    try {
      const cleanup = mod.register(ctx);
      if (cleanup) cleanups.push(cleanup);
    } catch (cause) {
      // The host never receives a stop() for a failed start, so release the earlier modules here.
      const failure = new Error(`OMH module "${mod.name}" failed to register`, { cause });
      try {
        await stop();
      } catch (cleanupFailure) {
        throw new AggregateError([failure, cleanupFailure], failure.message);
      }
      throw failure;
    }
  }
  return stop;
}

async function release(controller: AbortController, cleanups: readonly Cleanup[]): Promise<void> {
  controller.abort();
  const failures: unknown[] = [];
  for (const cleanup of cleanups.toReversed()) {
    try {
      await cleanup();
    } catch (failure) {
      failures.push(failure);
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, "OMH cleanup failed");
}
