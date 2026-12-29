// Puts OMH together: the features in `MODULES`, what they give the runner in `wire()`, and `start()`,
// which an adapter calls.
import { createAtWork } from "./at-work";
import { budget } from "./budget";
import { conductor } from "./conductor";
import { parseConfig } from "./config";
import { restrictDir } from "./files";
import { createEnsureReceipt } from "./gate/own-run";
import { receipts } from "./gate/receipts";
import { topLevel } from "./git";
import type { HostPort } from "./host/port";
import { scopeHost } from "./host/scope";
import { omhDir } from "./paths";
import { critic } from "./review/critic";
import { registerHooks } from "./runtime/hooks";
import type {
  Cleanup,
  FeatureContext,
  ModuleContext,
  OmhModule,
  RunnerParts,
} from "./runtime/module";
import { createRunner } from "./runtime/runner";
import { scouts } from "./scouts";
import { shipGuard } from "./ship/guard";
import { slashCommands } from "./slash-commands";
import { createTrace } from "./trace/file";
import { untestedRelease } from "./untested";
import { createVerify } from "./verify/effect";
import { createFacts } from "./verify/facts";
import { createEscalation, createNotices } from "./verify/notices";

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
  /** The host's release, when it is newer than those that OMH was tested on: each session is told. */
  untested?: string | undefined;
  /** Epoch ms, `Date.now` when left out. */
  now?: () => number;
}

export const MODULES: readonly OmhModule[] = [
  conductor,
  slashCommands,
  scouts,
  critic,
  // Before `receipts`, which hashes the work tree before a check runs. The guard must hear of a line
  // such as `bun test; git commit` before that, for a push sent beside it (#85). Results come in the
  // same order, so for `bun test && git push` the trace has the quest's `done` row before the run's.
  shipGuard,
  receipts,
  budget,
];

/** What the features give the runner. */
export function wire(ctx: FeatureContext): RunnerParts {
  return {
    facts: createFacts(ctx),
    effects: { verify: createVerify(createEnsureReceipt(ctx)) },
    notices: createNotices(ctx),
    questions: { escalation: createEscalation(ctx) },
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
  { options, directory, untested, now = Date.now }: StartInput,
  modules: readonly OmhModule[] = MODULES,
  parts: (ctx: FeatureContext) => RunnerParts = wire
): Promise<Stop> {
  const parsed = parseConfig(options);
  if (parsed.kind === "invalid") throw new Error(parsed.error);
  const [dir, root] = await Promise.all([omhDir(directory), topLevel(directory)]);
  if (dir.kind !== "ok" || root.kind !== "ok") return async () => {};
  // Only the first write makes the directory, so opening a repo leaves nothing in it.
  await restrictDir(dir.dir);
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
    atWork: createAtWork(parsed.config),
    config: parsed.config,
    root: root.dir,
    dir: dir.dir,
    trace: createTrace(dir.dir),
    now,
  };
  const runner = createRunner({ ...base, ...parts(base) });
  // Deferred first, so it runs last: the next `setup` never races a write from this instance.
  defer(runner.drain);
  const { read, update, dispatch, startNext } = runner;
  const ctx: ModuleContext = { ...base, runner: { read, update, dispatch, startNext } };
  const stop: Stop = () => {
    // A later call, from the host or an abort listener, waits for the first and never rejects. A
    // cleanup that awaited it would wait for itself.
    if (stopping) return stopping.catch(() => undefined);
    // Set before the release starts, so a call from an abort listener finds the stop under way.
    stopping = Promise.resolve().then(() => release(controller, cleanups));
    return stopping;
  };

  const hooks: OmhModule = { name: "runner", register: () => registerHooks({ ...ctx, runner }) };
  const untestedToo = untested === undefined ? [] : [untestedRelease(untested)];
  for (const mod of [hooks, ...modules, ...untestedToo]) {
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
