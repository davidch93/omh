export type Cleanup = () => void | Promise<void>;

export interface ModuleContext {
  /**
   * Aborts when the plugin stops, so a long effect ends instead of writing for a stale instance.
   * An abort listener must not throw: its error surfaces as uncaught, outside any cleanup.
   */
  signal: AbortSignal;
}

/** What each feature exports, listed once in `plugin.ts`. Whatever `register` acquires, its cleanup releases. */
export interface OmhModule {
  name: string;
  register(ctx: ModuleContext): Cleanup | undefined;
}
