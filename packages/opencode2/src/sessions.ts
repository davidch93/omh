// What OMH reads of a session, asked of the host when it is needed: the agent and the directory can
// change at any time, so only a parent, which never changes, is kept.
import type { SessionRef } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import { z } from "zod";
import type { Rule } from "./rules";

type Host = Pick<Plugin.Context, "session" | "agent" | "location">;

/** OpenCode's own default when config names none (#6). */
const DEFAULT_AGENT = "build";

/** Bounds on what is kept per session: past one, the oldest is asked of the host again. */
const PARENTS_KEPT = 1_024;
const OWNERS_KEPT = 4_096;

const HelperMetadataSchema = z.object({ omh: z.object({ parentID: z.string().min(1) }) });

/**
 * A helper session is created without the host's `parentID`, which would post its every stop into
 * the parent (#8), so the link lives in its metadata, where a fresh adapter instance reads it too.
 */
export function helperMetadata(parentID: string): { omh: { parentID: string } } {
  return { omh: { parentID } };
}

export interface SessionFacts {
  ref: SessionRef;
  /** Unset for a session that never chose one: it runs the host's default (#6). */
  agent: string | undefined;
  /** Where the session runs at this moment: a session can move (`opencode.session.move`). */
  directory: string;
  /** The session's own rules, which come after the agent's and the project's. */
  rules: readonly Rule[];
}

export interface Sessions {
  facts(id: string): Promise<SessionFacts>;
  /** The agent the session runs: its own, else the host's default. */
  agentOf(facts: SessionFacts): Promise<string>;
  /** A session's ref, with no host call for a helper this instance started. */
  ref(id: string): Promise<SessionRef>;
  /** Kept past the helper's removal, so a usage report that arrives late still finds the parent. */
  rememberHelper(id: string, parentID: string): void;
  /** Whether the session runs in this plugin instance's location. */
  owns(id: string): Promise<boolean>;
  /** Forgets where a session runs, after the host reports that it moved. */
  moved(id: string): void;
}

export function createSessions(host: Host): Sessions {
  const parents = new Map<string, string>();
  const owners = new Map<string, boolean>();
  const here = host.location.directory;

  const defaultAgent = async () => {
    // The host lists its default agent first: config's `default_agent` when that names a visible
    // primary agent, else `build`.
    const listed = await host.agent.list({ location: { directory: here } });
    return listed.data[0]?.id ?? DEFAULT_AGENT;
  };

  const facts = async (id: string): Promise<SessionFacts> => {
    const info = await host.session.get({ sessionID: id });
    const parentID =
      info.parentID ?? HelperMetadataSchema.safeParse(info.metadata).data?.omh.parentID;
    return {
      ref: parentID ? { id, parentID } : { id },
      agent: info.agent,
      directory: info.location.directory,
      rules: info.permissions ?? [],
    };
  };

  return {
    facts,
    agentOf: async (session) => session.agent ?? (await defaultAgent()),
    ref: async (id) => {
      const parentID = parents.get(id);
      return parentID ? { id, parentID } : (await facts(id)).ref;
    },
    rememberHelper: (id, parentID) => keep(parents, id, parentID, PARENTS_KEPT),
    owns: async (id) => {
      if (parents.has(id)) return true;
      const known = owners.get(id);
      if (known !== undefined) return known;
      const info = await host.session.get({ sessionID: id });
      const owned = info.location.directory === here;
      keep(owners, id, owned, OWNERS_KEPT);
      return owned;
    },
    moved: (id) => {
      owners.delete(id);
    },
  };
}

function keep<V>(map: Map<string, V>, key: string, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size <= limit) return;
  const oldest = map.keys().next().value;
  if (oldest !== undefined) map.delete(oldest);
}

/** The signals of hooks still running, by session, so the session's interrupt aborts each one. */
export interface InFlight {
  start(session: string): { signal: AbortSignal; end(): void };
  abort(session: string): void;
}

export function createInFlight(): InFlight {
  const running = new Map<string, Set<AbortController>>();
  return {
    start: (session) => {
      const controller = new AbortController();
      const held = running.get(session) ?? new Set();
      running.set(session, held.add(controller));
      const end = () => {
        held.delete(controller);
        if (held.size === 0 && running.get(session) === held) running.delete(session);
      };
      return { signal: controller.signal, end };
    },
    abort: (session) => {
      const held = running.get(session);
      running.delete(session);
      for (const controller of held ?? []) controller.abort();
    },
  };
}
