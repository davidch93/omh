// What OMH reads of a session, asked of the host when it is needed: the agent, the directory and the
// totals can change at any time. Only a session's ref, whose parent never changes, is kept, and for
// usage, whether the session runs here, until the host reports that it moved.
import type { SessionRef, UserPrompt } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import { z } from "zod";
import { remember } from "../remember";
import { spentOf } from "../vocabulary";

type Host = Pick<Plugin.Context, "session" | "agent" | "location">;

/** OpenCode's own default when neither config nor a plugin names one (#6). */
const DEFAULT_AGENT = "build";

/** Sessions kept per map: past it, the oldest is asked of the host again. */
const SESSIONS_KEPT = 4_096;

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
  /** The totals its last usage report gave. */
  spent: UserPrompt["spent"];
}

export interface Sessions {
  facts(id: string): Promise<SessionFacts>;
  /** The agent the session runs: its own, else the host's default. */
  agentOf(facts: SessionFacts): Promise<string>;
  /** The agent that the session at the top of its chain of parents runs. */
  topAgent(session: SessionRef): Promise<string>;
  /**
   * A session's ref, asked of the host the first time only, since a parent never changes. The
   * usage hook reads nothing else, so it costs no host call after that.
   */
  ref(id: string): Promise<SessionRef>;
  /** Kept past the helper's removal, so a usage report that arrives late still finds the parent. */
  rememberHelper(id: string, parentID: string): void;
  /** Whether the session runs in this plugin instance's location. */
  owns(id: string): Promise<boolean>;
  /** Forgets where a session runs, after the host reports that it moved. */
  moved(id: string): void;
}

export function createSessions(host: Host): Sessions {
  const refs = new Map<string, SessionRef>();
  const owners = new Map<string, boolean>();
  const here = host.location.directory;

  const defaultAgent = async (directory: string) => {
    // The host lists its default agent first: config's `default_agent`, else the one OMH registers
    // as the default (#126). It is `build` when that names no visible primary agent.
    const listed = await host.agent.list({ location: { directory } });
    return listed.data[0]?.id ?? DEFAULT_AGENT;
  };

  const facts = async (id: string): Promise<SessionFacts> => {
    const info = await host.session.get({ sessionID: id });
    const parentID =
      info.parentID ?? HelperMetadataSchema.safeParse(info.metadata).data?.omh.parentID;
    const ref = parentID ? { id, parentID } : { id };
    remember(refs, id, ref, SESSIONS_KEPT);
    return {
      ref,
      agent: info.agent,
      directory: info.location.directory,
      spent: spentOf(info),
    };
  };

  const agentOf = async ({ agent, directory }: SessionFacts) =>
    agent ?? (await defaultAgent(directory));

  const ref = async (id: string) => refs.get(id) ?? (await facts(id)).ref;

  const topOf = async ({ id, parentID }: SessionRef): Promise<string> =>
    parentID === undefined ? id : topOf(await ref(parentID));

  return {
    facts,
    agentOf,
    topAgent: async (session) => agentOf(await facts(await topOf(session))),
    ref,
    rememberHelper: (id, parentID) => {
      remember(refs, id, { id, parentID }, SESSIONS_KEPT);
      remember(owners, id, true, SESSIONS_KEPT);
    },
    owns: async (id) => {
      const known = owners.get(id);
      if (known !== undefined) return known;
      const owned = (await facts(id)).directory === here;
      remember(owners, id, owned, SESSIONS_KEPT);
      return owned;
    },
    moved: (id) => {
      owners.delete(id);
    },
  };
}
