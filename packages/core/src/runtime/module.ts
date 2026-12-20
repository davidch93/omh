import type { Config } from "../config";
import type { ScopedHost } from "../host/scope";
import type { Trace } from "../trace/file";
import type { Runner } from "./runner";

export type Cleanup = () => void | Promise<void>;

/** What a feature's runner pieces get: a module's context, before the runner exists. */
export interface FeatureContext {
  /**
   * Aborts when the plugin stops. Pass it to long work, such as `run`, so the work ends instead of
   * writing for a stale instance. Release resources with `defer`: an abort listener that throws
   * surfaces as uncaught.
   */
  signal: AbortSignal;
  /**
   * Releases `cleanup` when the plugin stops, after everything deferred later. Defer each resource as
   * soon as it is held, so a `register` that fails halfway still releases what it took.
   */
  defer(cleanup: Cleanup): void;
  /**
   * Defers each registration's release itself, so a reload never leaves a hook behind. An
   * `onToolBefore` handler's signal aborts with `signal` too, so it needs no second one.
   */
  host: ScopedHost;
  /** The plugin's options, with every default filled in. */
  config: Config;
  /**
   * The top level of the work tree: every tree hash, diff, check run and repo root is this path. A
   * session that moves elsewhere is not followed.
   */
  root: string;
  /** Its `append` never rejects, so no writer wraps it, and a failed write changes nothing. */
  trace: Trace;
  /** Epoch ms. Tests pass their own clock to `start`. */
  now: () => number;
}

export interface ModuleContext extends FeatureContext {
  /** The only writer of quest state (rule 4): read and update it, and raise `shipped` or `budget`. */
  runner: Runner;
}

/** What each feature exports, listed once in `plugin.ts`. */
export interface OmhModule {
  name: string;
  register(ctx: ModuleContext): void | Promise<void>;
}
