// What the Critic has spent in a session, kept in that session's metadata on the host. OpenCode's own `$`
// leaves it out: the Critic's session has no host parent, and is removed when the review ends ("Usage" in
// docs/reference/host-facts.md). The server's part adds the amount up here, and the TUI's part reads it back
// (`tui-spent.ts`). It is for the user's eyes alone: no edge, guard or prompt reads it.
import type { Plugin } from "@opencode/plugin";
import { z } from "zod";
import { remember } from "../remember";

/** Helpers kept: the last report of one comes after its session is gone. */
const HELPERS_KEPT = 256;

/** `session` is the one that the amount is for: a fork copies the metadata, while its own `$` starts at 0. */
const MetadataSchema = z.object({
  omh: z.object({ critic: z.object({ session: z.string(), usd: z.number().positive() }) }),
});

/** What is OMH's in a session's metadata: this entry, or a helper's `parentID` (`helperMetadata`). */
const OmhSchema = z.looseObject({});

/** What the Critic has spent in the session, in dollars, or `undefined` when its metadata names no amount. */
export function criticSpent(session: string, metadata: unknown): number | undefined {
  const entry = MetadataSchema.safeParse(metadata).data?.omh.critic;
  return entry?.session === session ? entry.usd : undefined;
}

export interface CriticSpending {
  /** Counts what `helper` reports from now on, a session that OMH started for `parent`. */
  track(helper: string, parent: string): void;
  /**
   * Adds what is new in a session's running total, in dollars, to its parent's amount. It passes over a
   * session that isn't tracked. Each call reads the metadata and writes it back, so wait for one before
   * the next.
   */
  report(session: string, total: number): Promise<void>;
}

export function createCriticSpending(host: Pick<Plugin.Context, "session">): CriticSpending {
  const helpers = new Map<string, { parent: string; counted: number }>();
  return {
    track: (helper, parent) => remember(helpers, helper, { parent, counted: 0 }, HELPERS_KEPT),
    report: async (session, total) => {
      const helper = helpers.get(session);
      if (!helper || total <= helper.counted) return;
      const { parent, counted } = helper;
      const { metadata } = await host.session.get({ sessionID: parent });
      const usd = (criticSpent(parent, metadata) ?? 0) + total - counted;
      const omh = { ...OmhSchema.safeParse(metadata?.omh).data, critic: { session: parent, usd } };
      // The host replaces the metadata whole, so what others keep there goes back with it.
      await host.session.update({ sessionID: parent, metadata: { ...metadata, omh } });
      // Only now, so the next report makes up for a write that failed.
      helper.counted = total;
    },
  };
}
