import { conductor } from "./conductor";
import { parseConfig } from "./config";
import { receipts } from "./gate/receipts";
import { topLevel } from "./git";
import type { HostPort } from "./host/port";
import { scopeHost } from "./host/scope";
import { omhDir } from "./paths";
import { registerHooks } from "./runtime/hooks";
import type { Cleanup, FeatureContext, ModuleContext, OmhModule } from "./runtime/module";
import { createRunner, type RunnerParts } from "./runtime/runner";
import { scouts } from "./scouts";
import { createTrace } from "./trace";

export type Stop = () => Promise<void>;

/** What an adapter hands `start` at each `setup`. */
export interface StartInput {
  /** The plugin's options as the host hands them over: `undefined` and `null` mean the defaults. */
  options?: unknown;
  /**
   * The project location this plugin instance serves. One host process serves every location, so
   * its working directory is not it.
   */
  directory: string;
  /** Epoch ms, `Date.now` when left out. */
  now?: () => number;
}

export const MODULES: readonly OmhModule[] = [conductor, scouts, receipts];

/**
 * What the features give the runner. A piece no feature has built yet throws when a quest reaches
 * it, and the runner writes a `fault` row, so until #21 each of the Conductor's stops writes one.
 * #21 builds the facts, `verify`, its notices and the escalation question, #22 `diagnose` and its
 * notices, #26 the budget question, and #29 and #30 the plan's `prepare` steps and `pinPlan`.
 */
function wire(_ctx: FeatureContext): RunnerParts {
  const missing = (what: string) => (): never => {
    throw new Error(`OMH has no ${what} yet`);
  };
  return {
    prepare: [],
    facts: missing("stop facts"),
    effects: { verify: missing("verify"), diagnose: missing("diagnose"), pinPlan: missing("plan") },
    notices: {
      verifying: missing("verifying notice"),
      green: missing("green notice"),
      red: missing("red notice"),
      step: missing("step notice"),
      diagnosing: missing("diagnosing notice"),
      diagnosis: missing("diagnosis notice"),
    },
    questions: { escalation: missing("escalation question"), budget: missing("budget question") },
  };
}

/**
 * Registers the runner's hooks, then each module in list order, with `options` parsed into
 * `ctx.config`. OpenCode re-runs `setup` on every reload after awaiting the previous `stop()`.
 * Invalid options reject before anything registers. If a module fails, everything deferred so far
 * is released and `start()` rejects. The host lists a `setup` that throws as failed, with its
 * message, and carries on without OMH. Outside a git work tree nothing registers: every feature
 * needs a diff, and a rejection would raise an error each time OpenCode opens a folder that is not
 * a project.
 */
export async function start(
  host: HostPort,
  { options, directory, now = Date.now }: StartInput,
  modules: readonly OmhModule[] = MODULES,
  parts: (ctx: FeatureContext) => RunnerParts = wire
): Promise<Stop> {
  const parsed = parseConfig(options);
  if (parsed.kind === "invalid") throw new Error(parsed.error);
  const [dir, root] = await Promise.all([omhDir(directory), topLevel(directory)]);
  if (dir.kind !== "ok" || root.kind !== "ok") return async () => {};
  const controller = new AbortController();
  const cleanups: Cleanup[] = [];
  let stopping: Promise<void> | undefined;
  const defer = (cleanup: Cleanup) => {
    // A bug: the caller held a resource for an instance that has stopped, without checking `signal`.
    if (stopping) throw new Error("OMH has stopped: release the resource instead of deferring it");
    cleanups.push(cleanup);
  };
  const { signal } = controller;
  const base: FeatureContext = {
    signal,
    defer,
    host: scopeHost(host, defer, signal),
    config: parsed.config,
    root: root.dir,
    trace: createTrace(dir.dir),
    now,
  };
  const runner = createRunner({ ...base, dir: dir.dir, ...parts(base) });
  // Deferred first, so it runs last: the next `setup` never races a write from this instance.
  defer(runner.drain);
  const { read, update, dispatch } = runner;
  const ctx: ModuleContext = { ...base, runner: { read, update, dispatch } };
  const stop: Stop = () => {
    // A later call, from the host or an abort listener, waits for the first and never rejects. A
    // cleanup that awaited it would wait for itself.
    if (stopping) return stopping.catch(() => undefined);
    // Set before the release starts, so a call from an abort listener finds the stop under way.
    stopping = Promise.resolve().then(() => release(controller, cleanups));
    return stopping;
  };

  const hooks: OmhModule = { name: "runner", register: () => registerHooks({ ...ctx, runner }) };
  for (const mod of [hooks, ...modules]) {
    try {
      await mod.register(ctx);
    } catch (cause) {
      // The host never receives a stop() for a failed start, so release what was deferred here.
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
