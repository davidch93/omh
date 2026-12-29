// The agents OMH registers or transforms, on one `agent.transform`, and their rules kept over the
// project's and the session's in `permission.evaluate` (#8).
import { type AgentDef, AgentDefSchema, type AgentId, messageOf, type Release } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { AgentEditor } from "@opencode/plugin/promise/agent";
import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import type { Log } from "./debug";
import { RULES_ONLY } from "./metadata";
import { agentRules, fetchRefusal, type Rule, refusal } from "./permissions/rules";
import { both, once, released, shared } from "./registrations";
import { describe, withHostSafety } from "./safety";
import type { Live } from "./sessions/helpers";
import { modelName, modelRef, SUBMIT_TOOL } from "./vocabulary";

type HostAgent = ReturnType<AgentEditor["list"]>[number];
type Transform = { id: AgentId; fn: (agent: AgentDef) => AgentDef };

export interface Agents {
  register(agent: AgentDef): Promise<Release>;
  transform(id: AgentId, fn: (agent: AgentDef) => AgentDef): Promise<Release>;
  /**
   * The rules that hold a call, whatever the project or the session allows: a live helper's own, or
   * else its agent's, which are the host's and then OMH's. None for an agent OMH does not name.
   */
  rulesOn(session: string, agent: string): readonly Rule[];
  /** Whether they give its shell as an allowlist. */
  allowlisted(session: string, agent: string): boolean;
  /** Keeps those rules at each permission check, as a registration does, and the user's for a helper. */
  holdRules(): Promise<Release>;
}

export function createAgents(
  host: Pick<Plugin.Context, "agent" | "permission">,
  /** The helper that lives in a session. Its rules open `submit`, whatever its agent's say. */
  helperIn: (session: string) => Pick<Live, "rules" | "parent"> | undefined,
  log: Log
): Agents {
  const registered = new Map<AgentId, AgentDef>();
  const transforms = new Set<Transform>();
  /** Each named agent's rules after OMH's changes, before the project's, read at the last apply. */
  const kept = new Map<string, readonly Rule[]>();
  const allowlisted = new Set<string>();

  const apply = (editor: AgentEditor) => {
    kept.clear();
    allowlisted.clear();
    const list = [...transforms];
    for (const id of new Set([...registered.keys(), ...list.map((t) => t.id)])) {
      const def = applyTo(editor, id, registered.get(id), list, log);
      if (typeof def?.permissions?.shell === "object") allowlisted.add(id);
      // The host applies the user's own `default_agent` after this, so it wins (host check, #126).
      if (def?.default) editor.default(id);
      const rules = editor.get(id)?.permissions;
      if (rules)
        kept.set(
          id,
          rules.map((rule) => ({ ...rule }))
        );
    }
  };

  const rulesOn = (session: string, agent: string) =>
    helperIn(session)?.rules ?? kept.get(agent) ?? [];
  const onlyReads = (session: string, agent: string) =>
    helperIn(session) !== undefined || allowlisted.has(agent);

  /**
   * Why the user's rules deny a helper's call, or `undefined`. Its session's rules beat theirs, their
   * denies too, so the host is asked again as if its parent's session made the call, where they hold
   * as they do for a Scout. A plugin can't read them (#134).
   */
  const deniedByUser = ({ agent, action, resources }: PermissionEvaluation, parent: string) =>
    host.permission
      .assert({
        sessionID: parent,
        ...(agent ? { agent } : {}),
        action,
        resources: [...resources],
        metadata: RULES_ONLY,
      })
      .then(() => undefined, messageOf);

  /**
   * The host puts the project's rules and the session's after the agent's, so they can lift any of
   * them. A Scout's session copies its parent's rules, so one that allows all would free its shell.
   */
  const deniedBecause = async (check: PermissionEvaluation): Promise<string | undefined> => {
    const { sessionID, agent, action, resources, metadata } = check;
    const helper = helperIn(sessionID);
    const own = agent
      ? (refusal(agent, action, resources, rulesOn(sessionID, agent)) ??
        (onlyReads(sessionID, agent) ? fetchRefusal(agent, action, metadata) : undefined))
      : undefined;
    if (own !== undefined || !helper || action === SUBMIT_TOOL) return own;
    return deniedByUser(check, helper.parent);
  };
  const evaluate = async (check: PermissionEvaluation) => {
    if (check.metadata?.rulesOnly === RULES_ONLY.rulesOnly) {
      // The user would see a request for a call that no session of theirs made. An ask denies nothing.
      if (check.effect === "ask") check.effect = "allow";
      return;
    }
    const message = check.effect === "deny" ? undefined : await deniedBecause(check);
    if (message !== undefined) {
      check.effect = "deny";
      check.message = message;
    }
    const { sessionID: session, agent, action, effect } = check;
    log("evaluate", { session, agent, action, effect });
  };

  const holdTransform = () =>
    released(
      host.agent.transform((editor) => {
        try {
          apply(editor);
        } catch (error) {
          log("error", { hook: "agent.transform", error: describe(error) });
        }
      })
    );
  const holdRules = shared(() =>
    released(
      host.permission.hook("evaluate", (check) =>
        withHostSafety(log, "permission.evaluate", () => evaluate(check))
      )
    )
  );
  const hold = shared(() => both(holdTransform, holdRules));

  /** The host rebuilds its agents from every transform on `reload`, so a change applies at once. */
  const add = async (remove: () => void): Promise<Release> => {
    let release: Release;
    try {
      release = await hold();
      await host.agent.reload();
    } catch (error) {
      remove();
      throw error;
    }
    return once(async () => {
      remove();
      // A host that is shutting down may refuse the reload; the hooks are released either way.
      await host.agent.reload().catch((error: unknown) => {
        log("error", { hook: "agent.reload", error: describe(error) });
      });
      await release();
    });
  };

  return {
    register: async (agent) => {
      if (registered.has(agent.id)) {
        throw new Error(`OMH: agent "${agent.id}" is already registered`);
      }
      registered.set(agent.id, agent);
      return add(() => registered.delete(agent.id));
    },
    transform: async (id, fn) => {
      const entry = { id, fn };
      transforms.add(entry);
      return add(() => transforms.delete(entry));
    },
    rulesOn,
    allowlisted: onlyReads,
    holdRules,
  };
}

/** Applies OMH's agent `id`, or its transforms of the host's: the result, or none for no agent. */
function applyTo(
  editor: AgentEditor,
  id: AgentId,
  registered: AgentDef | undefined,
  transforms: readonly Transform[],
  log: Log
): AgentDef | undefined {
  const own = transforms.filter((t) => t.id === id);
  if (registered) {
    const def = own.reduce((agent, t) => transformed(agent, t, log), registered);
    editor.update(id, (agent) => writeRegistered(agent, def));
    return def;
  }
  const agent = editor.get(id);
  if (!agent) return undefined;
  const before = readHostAgent(id, agent);
  const after = own.reduce((def, t) => transformed(def, t, log), before);
  editor.update(id, (target) => writeTransformed(target, before, after));
  return after;
}

/** A transform that throws or returns what `AgentDefSchema` refuses is skipped. */
function transformed(agent: AgentDef, transform: Transform, log: Log): AgentDef {
  try {
    return AgentDefSchema.parse(transform.fn(agent));
  } catch (error) {
    log("error", { hook: `transformAgent ${transform.id}`, error: describe(error) });
    return agent;
  }
}

/**
 * A host agent as a transform sees it: its own `name`, `color`, `model` and mode, with no `prompt`
 * and no `permissions`, so a transform that extends its input never copies the host's text.
 */
function readHostAgent(id: AgentId, agent: HostAgent): AgentDef {
  const mode = agent.mode === "subagent" ? "subagent" : agent.hidden ? "internal" : "primary";
  const color = typeof agent.color === "string" && /^#[0-9a-fA-F]{6}$/.test(agent.color);
  return {
    id,
    mode,
    ...(agent.name ? { name: agent.name } : {}),
    ...(color ? { color: agent.color as string } : {}),
    ...(agent.model ? { model: modelName(agent.model) } : {}),
  };
}

/**
 * `prompt` goes in `instructions`, which the host sends after its own prompt. `system` would replace
 * that prompt, with its tone, conventions and tool guidance, which the Conductor needs (#23).
 */
function writeRegistered(agent: HostAgent, def: AgentDef): void {
  writeMode(agent, def.mode);
  if (def.name) agent.name = def.name as HostAgent["name"];
  if (def.color) agent.color = def.color;
  const model = def.model && modelRef(def.model);
  if (model) agent.model = model as HostAgent["model"];
  if (def.prompt) agent.instructions = framed(def.id, def.prompt);
  if (def.permissions) agent.permissions.push(...agentRules(def.permissions));
}

/** Only what the transform changed is written, and its `prompt` and rules come after the host's. */
function writeTransformed(agent: HostAgent, before: AgentDef, after: AgentDef): void {
  if (after.mode !== before.mode) writeMode(agent, after.mode);
  const renamed = after.name !== undefined && after.name !== before.name;
  if (renamed) agent.name = after.name as HostAgent["name"];
  if (after.color && after.color !== before.color) agent.color = after.color;
  const model = after.model !== before.model && after.model && modelRef(after.model);
  if (model) agent.model = model as HostAgent["model"];
  if (after.prompt || renamed) {
    agent.instructions = withPrompt(after.id, agent.instructions, after.prompt);
  }
  if (after.permissions) agent.permissions.push(...agentRules(after.permissions));
}

/** An `internal` agent is a hidden primary one: the subagent tool refuses it, and no picker lists it. */
function writeMode(agent: HostAgent, mode: AgentDef["mode"]): void {
  agent.mode = mode === "subagent" ? "subagent" : "primary";
  agent.hidden = mode === "internal";
}

/**
 * The host's instructions with OMH's prompt after them. The plan agent's are `{ selected,
 * unselected }`, and the host sends `selected` as written (#8). Text instructions are framed anew.
 */
function withPrompt(
  id: AgentId,
  instructions: HostAgent["instructions"],
  prompt: string | undefined
): HostAgent["instructions"] {
  if (typeof instructions === "object") {
    if (!prompt) return instructions;
    return { ...instructions, selected: `${instructions.selected}\n\n${prompt}` };
  }
  const text = [instructions, prompt].filter((part) => part).join("\n\n");
  return text ? framed(id, text) : instructions;
}

/**
 * The host frames text instructions with the agent's display name, which holds a persona that no
 * prompt may name, so OMH frames them itself, in the host's words around the agent's id (#23).
 */
function framed(id: AgentId, text: string): HostAgent["instructions"] {
  const as = `the ${id} agent`;
  return {
    selected: `You are ${as}. Follow these instructions while you are ${as}:\n${text}`,
    unselected: `You are no longer ${as}. Stop following the instructions you were given as ${as}. Keep following anything the user asked for.`,
  };
}
