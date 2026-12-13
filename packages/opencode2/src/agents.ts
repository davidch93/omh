// The agents OMH registers or transforms, on one `agent.transform`, and their rules kept over the
// project's in `permission.evaluate`, as the host's own browser plugin keeps its own (#8).
import { type AgentDef, AgentDefSchema, type AgentId, type Release } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { AgentEditor } from "@opencode/plugin/promise/agent";
import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import type { Log } from "./debug";
import { agentRules, type Rule, refusal } from "./rules";
import { describe, withHostSafety } from "./safety";
import { once, shared } from "./shared";
import { modelRef } from "./vocabulary";

type HostAgent = ReturnType<AgentEditor["list"]>[number];
type Transform = { id: AgentId; fn: (agent: AgentDef) => AgentDef };

export interface Agents {
  register(agent: AgentDef): Promise<Release>;
  transform(id: AgentId, fn: (agent: AgentDef) => AgentDef): Promise<Release>;
  /** OMH gives this agent's shell as an allowlist, which also refuses a background run. */
  allowlisted(agent: string): boolean;
}

export function createAgents(
  host: Pick<Plugin.Context, "agent" | "permission">,
  sessionRules: (session: string) => Promise<readonly Rule[]>,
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
      const rules = editor.get(id)?.permissions;
      if (rules)
        kept.set(
          id,
          rules.map((rule) => ({ ...rule }))
        );
    }
  };

  /**
   * The host has already applied the session's rules, last, so they can only lift a deny of OMH's,
   * never add one. So they are read only when the agent's own rules refuse something, which keeps
   * an allowed check, the common one, free of host calls.
   */
  const evaluate = async (check: PermissionEvaluation) => {
    const own = check.agent && kept.get(check.agent);
    log("evaluate", { session: check.sessionID, agent: check.agent, action: check.action });
    if (!own || !check.agent || check.effect === "deny") return;
    if (!refusal(check.agent, check.action, check.resources, own)) return;
    const rules = [...own, ...(await sessionRules(check.sessionID))];
    const message = refusal(check.agent, check.action, check.resources, rules);
    if (!message) return;
    check.effect = "deny";
    check.message = message;
  };

  const hold = shared(async () => {
    const transform = await host.agent.transform((editor) => {
      try {
        apply(editor);
      } catch (error) {
        log("error", { hook: "agent.transform", error: describe(error) });
      }
    });
    try {
      const evaluation = await host.permission.hook("evaluate", (check) =>
        withHostSafety(log, "permission.evaluate", undefined, () => evaluate(check))
      );
      return async () => {
        await evaluation.dispose();
        await transform.dispose();
      };
    } catch (error) {
      await transform.dispose();
      throw error;
    }
  });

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
    allowlisted: (agent) => allowlisted.has(agent),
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
    ...(agent.model ? { model: `${agent.model.providerID}/${agent.model.id}` } : {}),
  };
}

function writeRegistered(agent: HostAgent, def: AgentDef): void {
  writeMode(agent, def.mode);
  if (def.name) agent.name = def.name as HostAgent["name"];
  if (def.color) agent.color = def.color;
  const model = def.model && modelRef(def.model);
  if (model) agent.model = model as HostAgent["model"];
  if (def.prompt !== undefined) agent.system = def.prompt;
  if (def.permissions) agent.permissions.push(...agentRules(def.permissions));
}

/** Only what the transform changed is written, and its `prompt` and rules come after the host's. */
function writeTransformed(agent: HostAgent, before: AgentDef, after: AgentDef): void {
  if (after.mode !== before.mode) writeMode(agent, after.mode);
  if (after.name && after.name !== before.name) agent.name = after.name as HostAgent["name"];
  if (after.color && after.color !== before.color) agent.color = after.color;
  const model = after.model !== before.model && after.model && modelRef(after.model);
  if (model) agent.model = model as HostAgent["model"];
  if (after.prompt) agent.instructions = withPrompt(agent.instructions, after.prompt);
  if (after.permissions) agent.permissions.push(...agentRules(after.permissions));
}

/** An `internal` agent is a hidden primary one: the subagent tool refuses it, and no picker lists it. */
function writeMode(agent: HostAgent, mode: AgentDef["mode"]): void {
  agent.mode = mode === "subagent" ? "subagent" : "primary";
  agent.hidden = mode === "internal";
}

/** The plan agent's instructions are `{ selected, unselected }`: `selected` reaches it alone (#8). */
function withPrompt(
  instructions: HostAgent["instructions"],
  prompt: string
): HostAgent["instructions"] {
  if (instructions === undefined || instructions === "") return prompt;
  if (typeof instructions === "string") return `${instructions}\n\n${prompt}`;
  return { ...instructions, selected: `${instructions.selected}\n\n${prompt}` };
}
