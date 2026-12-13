import type { Config } from "../config";
import type { ScopedHost } from "../host/scope";

export type Cleanup = () => void | Promise<void>;

export interface ModuleContext {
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
}

/** What each feature exports, listed once in `plugin.ts`. */
export interface OmhModule {
  name: string;
  register(ctx: ModuleContext): void | Promise<void>;
}
