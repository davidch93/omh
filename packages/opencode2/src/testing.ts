// Test-only: a stub of OpenCode's plugin context, holding what the adapter registers and calls,
// so its tests drive hooks and events as the host would, with no running OpenCode.
import type { HostPort } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { Log } from "./debug";
import { createOpenCodeHost, type HostOptions } from "./host";
import type { Rule } from "./permissions/rules";
import type { ModelRef, Usage } from "./vocabulary";

// biome-ignore lint/suspicious/noExplicitAny: a hook's payload is the host's to type, per hook.
type Callback = (payload: any) => unknown;

export interface StubSession extends Usage {
  id: string;
  parentID?: string;
  agent?: string;
  metadata?: Record<string, unknown>;
  permissions?: Rule[];
  location: { directory: string };
}

export interface StubAgent {
  id: string;
  name: string;
  mode: "subagent" | "primary" | "all";
  hidden: boolean;
  color?: string;
  model?: ModelRef;
  system?: string;
  instructions?: string | { selected: string; unselected: string };
  permissions: Rule[];
}

export interface StubTool {
  name: string;
  description: string;
  options?: { codemode?: boolean };
  execute(input: unknown, context: { sessionID: string }): Promise<unknown>;
}

/** What the host hands a command that the user sent. */
export interface StubInvocation {
  sessionID: string;
  prompt: { text: string; files?: unknown[] };
  delivery: "steer" | "queue";
}

export interface StubCommand {
  name: string;
  description?: string;
  execute(input: StubInvocation): Promise<void>;
}

interface StubForm {
  id: string;
  sessionID: string;
  input: unknown;
  state: { status: "pending" } | { status: "answered"; answer: unknown } | { status: "cancelled" };
}

interface StubRequest {
  id: string;
  sessionID: string;
  metadata?: Record<string, unknown>;
}

export interface StubCall {
  method: string;
  input: unknown;
}

export interface StubEvent {
  type: string;
  data: Record<string, unknown> & { sessionID: string };
}

export interface StubInit {
  /** The release `app.version` reports: 2.5.1 unless a test says otherwise. */
  version?: string;
  directory?: string;
  /** The project's folder: `directory`, unless a test says that one lies below it. */
  root?: string;
  options?: unknown;
  sessions?: StubSession[];
  /** The host's agents, before any transform; `agent.list` lists them in this order, a default first. */
  agents?: StubAgent[];
}

export interface Stub {
  context: Plugin.Context;
  /** Every host call the adapter made, in order. */
  calls: StubCall[];
  callsOf(method: string): unknown[];
  sessions: Map<string, StubSession>;
  /** `session.context`'s messages, by session. */
  messages: Map<string, unknown[]>;
  /** The goal plugin's `get` result, by session. */
  goals: Map<string, unknown>;
  forms: Map<string, StubForm>;
  /** What the project's rules say of every call that asks through `permission.assert`. */
  permission: "allow" | "ask" | "deny";
  /** The permission requests waiting for the user, by id. */
  requests: Map<string, StubRequest>;
  /** Runs when the adapter prompts a session, as the host would start the run. */
  onPrompt: (input: { sessionID: string; text: string }) => Promise<void> | void;
  /** Live registrations, by hook (`session:prompt`, `tool:execute.before`) or transform kind. */
  live(): Record<string, number>;
  /** Runs every callback registered on `hook` in turn, as the host does, and returns `payload`. */
  fire<T>(hook: string, payload: T): Promise<T>;
  /** Pushes an event to every subscriber that asked for its type. */
  emit(event: StubEvent): void;
  /** Lets every listener and handler the last call started run to its end. */
  settle(): Promise<void>;
  /** The host's agents after every agent transform, as a `reload` builds and lists them. */
  agents(): StubAgent[];
  tools(): StubTool[];
  /** The commands plugins added, as the host lists them. */
  commands(): StubCommand[];
}

export function createStub(init: StubInit = {}): Stub {
  const directory = init.directory ?? "/repo";
  const sessions = new Map((init.sessions ?? []).map((session) => [session.id, session]));
  const baseAgents = init.agents ?? [];
  const hooks = new Map<string, Set<Callback>>();
  const subscribers = new Set<{ types: ReadonlySet<string>; push(event: StubEvent): void }>();
  const calls: StubCall[] = [];
  const forms = new Map<string, StubForm>();
  const requests = new Map<string, StubRequest>();
  /** What each open request's `assert` waits for. */
  const replies = new Map<string, PromiseWithResolvers<void>>();
  let ids = 0;

  const record = (method: string, input?: unknown) => calls.push({ method, input });
  const set = (key: string) => {
    const existing = hooks.get(key) ?? new Set<Callback>();
    hooks.set(key, existing);
    return existing;
  };
  const register = async (key: string, callback: Callback) => {
    set(key).add(callback);
    return {
      dispose: async () => {
        set(key).delete(callback);
      },
    };
  };
  const session = (id: string) => {
    const found = sessions.get(id);
    if (!found) throw new Error(`no session ${id}`);
    return structuredClone(found);
  };

  const agents = (): StubAgent[] => {
    const list = structuredClone(baseAgents);
    let first: string | undefined;
    const editor = {
      get: (id: string) => list.find((agent) => agent.id === id),
      default: (id: string | undefined) => {
        first = id;
      },
      update: (id: string, update: (agent: StubAgent) => void) => {
        let agent = list.find((a) => a.id === id);
        if (!agent) {
          agent = { id, name: id, mode: "all", hidden: false, permissions: [] };
          list.push(agent);
        }
        update(agent);
      },
    };
    for (const transform of set("agent.transform")) transform(editor);
    return list.sort((a, b) => Number(b.id === first) - Number(a.id === first));
  };

  const collect = <T>(key: string): T[] => {
    const added: T[] = [];
    for (const transform of set(key)) transform({ add: (item: T) => added.push(item) });
    return added;
  };

  const stub: Stub = {
    calls,
    callsOf: (method) => calls.filter((call) => call.method === method).map((call) => call.input),
    sessions,
    messages: new Map(),
    goals: new Map(),
    forms,
    permission: "allow",
    requests,
    onPrompt: () => {},
    live: () => {
      const counts: Record<string, number> = {};
      for (const [key, callbacks] of hooks) if (callbacks.size > 0) counts[key] = callbacks.size;
      const streams = subscribers.size;
      return streams > 0 ? { ...counts, events: streams } : counts;
    },
    fire: async (hook, payload) => {
      for (const callback of [...set(hook)]) await callback(payload);
      return payload;
    },
    emit: (event) => {
      for (const subscriber of [...subscribers]) {
        if (subscriber.types.has(event.type)) subscriber.push(event);
      }
    },
    settle: () => new Promise((resolve) => setImmediate(resolve)),
    agents,
    tools: () => collect<StubTool>("tool.transform"),
    commands: () => collect<StubCommand>("command.transform"),
    context: undefined as unknown as Plugin.Context,
  };

  const context = {
    id: "omh",
    app: { name: "opencode", version: init.version ?? "2.5.1", channel: "latest" },
    options: init.options,
    location: { directory, project: { directory: init.root ?? directory } },
    session: {
      hook: (name: string, callback: Callback) => register(`session:${name}`, callback),
      get: async ({ sessionID }: { sessionID: string }) => {
        record("session.get", { sessionID });
        return session(sessionID);
      },
      create: async (input: Partial<StubSession> & StubSession["location"]) => {
        record("session.create", input);
        const id = `ses_helper${++ids}`;
        sessions.set(id, stubSession(id, { location: { directory }, ...structuredClone(input) }));
        return session(id);
      },
      // As on the host, the metadata given takes the place of all that was there.
      update: async (input: { sessionID: string; metadata: Record<string, unknown> }) => {
        record("session.update", input);
        const found = sessions.get(input.sessionID);
        if (!found) throw new Error(`no session ${input.sessionID}`);
        found.metadata = structuredClone(input.metadata);
      },
      switchAgent: async (input: { sessionID: string; agent: string }) => {
        record("session.switchAgent", input);
        const found = sessions.get(input.sessionID);
        if (!found) throw new Error(`no session ${input.sessionID}`);
        found.agent = input.agent;
      },
      prompt: async (input: { sessionID: string; text: string }) => {
        record("session.prompt", input);
        await stub.onPrompt(input);
        return {};
      },
      remove: async (input: { sessionID: string }) => {
        record("session.remove", input);
        sessions.delete(input.sessionID);
      },
      synthetic: async (input: unknown) => {
        record("session.synthetic", input);
        return {};
      },
      context: async ({ sessionID }: { sessionID: string }) => stub.messages.get(sessionID) ?? [],
      form: {
        create: async (input: { sessionID: string }) => {
          record("session.form.create", input);
          const id = `frm_${++ids}`;
          forms.set(id, { id, sessionID: input.sessionID, input, state: { status: "pending" } });
          return { id };
        },
        get: async ({ formID }: { formID: string }) => {
          const form = forms.get(formID);
          if (!form) throw new Error(`no form ${formID}`);
          return { id: form.id, state: form.state };
        },
        cancel: async (input: { formID: string }) => {
          record("session.form.cancel", input);
          const form = forms.get(input.formID);
          if (form) form.state = { status: "cancelled" };
        },
        list: async ({ sessionID }: { sessionID: string }) =>
          [...forms.values()].filter(
            (form) => form.sessionID === sessionID && form.state.status === "pending"
          ),
      },
    },
    tool: {
      hook: (name: string, callback: Callback) => register(`tool:${name}`, callback),
      transform: (callback: Callback) => register("tool.transform", callback),
    },
    command: {
      transform: (callback: Callback) => register("command.transform", callback),
    },
    agent: {
      transform: (callback: Callback) => register("agent.transform", callback),
      list: async (input: unknown) => {
        record("agent.list", input);
        return { data: agents().filter((agent) => !agent.hidden) };
      },
      get: async ({ agentID }: { agentID: string }) => {
        const data = agents().find((agent) => agent.id === agentID);
        if (!data) throw new Error(`no agent ${agentID}`);
        return { data };
      },
      reload: async () => {
        record("agent.reload");
      },
    },
    permission: {
      hook: (name: string, callback: Callback) => register(`permission:${name}`, callback),
      assert: async (input: Omit<StubRequest, "id"> & { action: string }) => {
        record("permission.assert", input);
        if (stub.permission === "deny") throw new Error(`Permission denied: ${input.action}`);
        if (stub.permission === "allow") return;
        // A hook may settle what would ask.
        const { effect } = await stub.fire("permission:evaluate", { ...input, effect: "ask" });
        if (effect === "allow") return;
        // The host opens a request a moment after the call.
        await stub.settle();
        const id = `per_${++ids}`;
        const reply = Promise.withResolvers<void>();
        replies.set(id, reply);
        requests.set(id, { ...input, id });
        await reply.promise;
      },
      list: async ({ sessionID }: { sessionID: string }) =>
        [...requests.values()].filter((request) => request.sessionID === sessionID),
      reply: async ({ requestID, decision }: { requestID: string; decision: string }) => {
        if (!requests.delete(requestID)) throw new Error("Permission request not found");
        const reply = replies.get(requestID);
        if (decision === "reject") reply?.reject(new Error("Permission declined"));
        else reply?.resolve();
      },
    },
    shell: {
      hook: (name: string, callback: Callback) => register(`shell:${name}`, callback),
    },
    event: {
      subscribe: ({ types, signal }: { types: readonly string[]; signal?: AbortSignal }) => {
        const queue: StubEvent[] = [];
        let wake = () => {};
        const subscriber = {
          types: new Set(types),
          push: (event: StubEvent) => {
            queue.push(event);
            wake();
          },
        };
        // Subscribed at the call, as the host's stream is, not at the first read.
        subscribers.add(subscriber);
        return (async function* () {
          try {
            while (!signal?.aborted) {
              const event = queue.shift();
              if (event) {
                yield event;
                continue;
              }
              await new Promise<void>((resolve) => {
                wake = resolve;
                signal?.addEventListener("abort", () => resolve(), { once: true });
              });
            }
          } finally {
            subscribers.delete(subscriber);
          }
        })();
      },
    },
    rpc: (definition: { id: string }) => ({
      get: async (input: { sessionID: string }) => {
        record(`rpc ${definition.id}.get`, input);
        return stub.goals.get(input.sessionID) ?? null;
      },
    }),
  };
  stub.context = context as unknown as Plugin.Context;
  return stub;
}

/** Answers or closes the form the adapter created, and tells the event stream, as the host does. */
export function replyForm(stub: Stub, formID: string, answer: unknown): void {
  const form = stub.forms.get(formID);
  if (!form) throw new Error(`no form ${formID}`);
  form.state = { status: "answered", answer };
  stub.emit({ type: "form.replied", data: { id: formID, sessionID: form.sessionID, answer } });
}

/** A primary agent as the host lists it. */
export function hostAgent(id: string, overrides: Partial<StubAgent> = {}): StubAgent {
  return { id, name: id, mode: "primary", hidden: false, permissions: [], ...overrides };
}

/** A session in `/repo` that has spent nothing, unless `overrides` say. */
export function stubSession(id: string, overrides: Partial<StubSession> = {}): StubSession {
  const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
  return { id, location: { directory: "/repo" }, cost: 0, tokens, ...overrides };
}

export interface LogLine {
  event: string;
  fields?: Record<string, unknown> | undefined;
}

/** A debug log that keeps its lines. */
export function recorder(): { lines: LogLine[]; log: Log } {
  const lines: LogLine[] = [];
  return { lines, log: (event, fields) => void lines.push({ event, fields }) };
}

/** The adapter on a stub context, with every line it logged. `shell` is the user's login shell. */
export function stubHost(
  init: StubInit = {},
  { home = "/home/user", ...options }: Partial<Omit<HostOptions, "log">> = {}
): { stub: Stub; host: HostPort; lines: LogLine[] } {
  const stub = createStub(init);
  const { lines, log } = recorder();
  const host = createOpenCodeHost(stub.context, { log, home, ...options });
  return { stub, host, lines };
}

export function logged(lines: readonly LogLine[], event: string): LogLine[] {
  return lines.filter((line) => line.event === event);
}

/** Resolves to the id of a permission request, once the host has opened one. */
export async function openedRequest(stub: Stub): Promise<string> {
  while (stub.requests.size === 0) await stub.settle();
  const [id = ""] = stub.requests.keys();
  return id;
}

/** Resolves once `signal` aborts. */
export function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/**
 * An `execute.before` payload: a shell call in `ses_1` by `build`, with `overrides` on top. `info` is
 * the tool's registration, which the host leaves out for a tool it did not offer the agent.
 */
export function toolBefore(input: unknown, overrides: Record<string, unknown> = {}) {
  return {
    tool: "shell",
    codemode: false,
    sessionID: "ses_1",
    agent: "build",
    messageID: "msg_1",
    id: "call_1",
    info: {},
    input,
    ...overrides,
  };
}

/** The `execute.after` payload of `toolBefore`'s `bun test` call. */
export function toolAfter(
  result: Record<string, unknown>,
  overrides: Record<string, unknown> = {}
) {
  return { ...toolBefore({ command: "bun test" }), ...result, ...overrides };
}

/** A completed shell call's result, as `execute.after` carries it. */
export function shellOutput(exitCode: number | null, output: string, wallTimeSeconds: number) {
  return { status: "completed", result: { output: { exitCode, output, wallTimeSeconds } } };
}

/** A usage report of the session, of nothing unless `spent` says. */
export function usageEvent(sessionID: string, spent: Partial<Usage> = {}): StubEvent {
  const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
  return { type: "session.usage.updated", data: { sessionID, cost: 0, tokens, ...spent } };
}

/** The event the host sends when the user interrupts the session's run. */
export function interruptedEvent(sessionID: string): StubEvent {
  return { type: "session.execution.interrupted", data: { sessionID, reason: "user" } };
}
