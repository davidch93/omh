// The in-memory host for tests, re-exported by `@omh/core/testing`. Production code never imports
// it: the boundary test checks. Inbound payloads are parsed with the port's schemas, as the adapter
// parses the host's, so a test that emits a malformed payload fails where the adapter would.
import { type HostPort, ToolRefusal } from "./port";
import type { Registration } from "./scope";
import {
  type AgentDef,
  AgentDefSchema,
  type AgentId,
  type Answer,
  AnswerSchema,
  deliveryKey,
  type ExecOptions,
  type ExecOutcome,
  type Goal,
  type HelperOptions,
  type HelperResult,
  type Idle,
  IdleSchema,
  NoticeSchema,
  type Question,
  QuestionSchema,
  type Release,
  type SessionRef,
  type ToolCall,
  ToolCallSchema,
  type ToolChange,
  ToolChangeSchema,
  type ToolResult,
  ToolResultSchema,
  type UsageUpdate,
  UsageUpdateSchema,
  type UserPrompt,
  UserPromptSchema,
} from "./types";

/** Hooks are counted by `live()` instead, and queries are not logged. */
type Query = "hasOpenQuestion" | "activeGoal" | "topAgent";
type Logged = Exclude<keyof HostPort, `on${string}` | Query>;
export type FakeCall = { [M in Logged]: { method: M; args: Parameters<HostPort[M]> } }[Logged];

/** What a scripted command did. Left out: exit 0, no output, 0 ms. */
export interface FakeExec {
  exitCode?: number | null;
  output?: string;
  /** Reported, never waited: past `timeoutMs`, the run times out. */
  ms?: number;
  /** The session's permissions did not let OMH run it, so the rest says nothing. */
  refused?: boolean;
}

/** What a scripted helper did: each payload it passed to `submit`, in order, and how long it ran. */
export interface FakeHelper {
  submits?: readonly unknown[];
  /** What the host ran it on when its options name no model. */
  model?: string;
  /** Reported, never waited: past `timeoutMs`, the helper times out. */
  ms?: number;
}

/** A script that returns a promise keeps its call running until the promise settles or aborts. */
export interface FakeScripts {
  ask?: (session: SessionRef, question: Question) => Answer | Promise<Answer>;
  exec?: (command: string, options: ExecOptions) => FakeExec | Promise<FakeExec>;
  createHelper?: (options: HelperOptions<unknown>) => FakeHelper | Promise<FakeHelper>;
  topAgent?: (session: SessionRef) => string | undefined;
}

/**
 * `timeoutMs` is the longest one any handler returned. The adapter raises the call's own to it.
 * `pipefail` is there when a handler asked for it and the fake's shell has it, and `command` when one
 * also gave a line to run in place of the call's. Two different lines give neither, as the adapter
 * does.
 */
export type ToolBeforeOutcome =
  | { kind: "allowed"; timeoutMs?: number; pipefail?: true; command?: string }
  | { kind: "refused"; reason: string };

/** What a test reports for a call: the fake says whether it ran with `pipefail`. */
export type FakeToolResult = Omit<ToolResult, "pipefail">;

export interface FakeDriver {
  /** Every outbound call so far, in order. */
  readonly calls: readonly FakeCall[];
  /**
   * Every text OMH showed the user so far, in order: a notice's label, a question, its options, a
   * command's description.
   */
  readonly shown: readonly string[];
  /**
   * Every text OMH gave an agent so far, in order: a notice's text, a refusal, a command's prompt, a
   * helper's and what its `submit` says it is for.
   */
  readonly read: readonly string[];
  /** Read at each call, so a test may change it midway. An unscripted call rejects. */
  readonly script: FakeScripts;
  /** Unreleased registrations, by method. */
  live(): Record<Registration, number>;
  emitUserPrompt(prompt: UserPrompt): Promise<void>;
  /**
   * The user sends `/name typed`: the prompt comes from the command, to its agent, and the rest of it,
   * such as its session, from `prompt`. Rejects when OMH holds no command of that name.
   */
  emitCommand(
    name: string,
    typed: string,
    prompt: Omit<UserPrompt, "text" | "agent">
  ): Promise<void>;
  /**
   * Stops at the first handler that throws `ToolRefusal`. Any other throw rejects, as does a
   * change returned for a call that is not a shell call. Aborting `signal` is the host dropping
   * the call; left out, it never aborts.
   */
  emitToolBefore(call: ToolCall, signal?: AbortSignal): Promise<ToolBeforeOutcome>;
  /** `result.pipefail` is true when the call's `emitToolBefore` turned it on, as the adapter's is. */
  emitToolAfter(call: ToolCall, result: FakeToolResult): Promise<void>;
  /** Aborting `signal` is the user interrupting the run; left out, it never aborts. */
  emitIdle(idle: Idle, signal?: AbortSignal): Promise<void>;
  emitRunEnd(session: string): Promise<void>;
  emitUsage(usage: UsageUpdate): Promise<void>;
  /** The agent OMH registered under `id`, else `base`, with every live transform applied in order. */
  agent(id: AgentId, base?: AgentDef): AgentDef | undefined;
  /** A question the agent asked the user, which `hasOpenQuestion` counts beside OMH's own. */
  setOpenQuestion(session: SessionRef, open: boolean): void;
  setGoal(session: SessionRef, goal: Goal | undefined): void;
  /**
   * Whether the shell honours a handler's `pipefail`: true until a test sets it false, as the
   * adapter's does under a shell such as fish.
   */
  setPipefail(supported: boolean): void;
}

export interface FakeHost {
  host: HostPort;
  driver: FakeDriver;
}

const ABORTED = Symbol("aborted");

export function createFakeHost(script: FakeScripts = {}): FakeHost {
  const calls: FakeCall[] = [];
  const shown: string[] = [];
  const read: string[] = [];
  const live: { [K in Registration]: Set<Parameters<HostPort[K]>> } = {
    onUserPrompt: new Set(),
    onToolBefore: new Set(),
    onToolAfter: new Set(),
    onIdle: new Set(),
    onRunEnd: new Set(),
    onUsage: new Set(),
    registerAgent: new Set(),
    transformAgent: new Set(),
    registerCommand: new Set(),
  };
  const asking = new Map<string, number>();
  const agentAsking = new Set<string>();
  const goals = new Map<string, Goal>();
  let pipefailSupported = true;
  /** The shell calls that run with `pipefail`, by session and id, until their result. */
  const piped = new Set<string>();

  const hold = <K extends Registration>(method: K, args: Parameters<HostPort[K]>): Release => {
    const held = live[method];
    held.add(args);
    return async () => {
      held.delete(args);
    };
  };
  const log = (call: FakeCall) => {
    calls.push(call);
  };

  /** How the call runs, as the adapter would run it with `changes`. */
  const allowed = (call: ToolCall, changes: readonly ToolChange[]): ToolBeforeOutcome => {
    const longest = Math.max(0, ...changes.map((change) => change.timeoutMs ?? 0));
    const runs = { kind: "allowed" as const, ...(longest > 0 ? { timeoutMs: longest } : {}) };
    const [command, ...others] = new Set(changes.flatMap((change) => change.command ?? []));
    if (others.length > 0 || !pipefailSupported || !changes.some((change) => change.pipefail)) {
      return runs;
    }
    piped.add(deliveryKey(call));
    return { ...runs, pipefail: true, ...(command === undefined ? {} : { command }) };
  };

  const ask = async (session: SessionRef, input: Question, signal: AbortSignal) => {
    const question = QuestionSchema.parse(input);
    shown.push(question.title, question.text, ...question.options.map(({ label }) => label));
    const answer = scripted(script.ask, "ask");
    asking.set(session.id, (asking.get(session.id) ?? 0) + 1);
    try {
      const given = await unlessAborted(signal, () => answer(session, question));
      if (given === ABORTED) return { kind: "dismissed" } as const;
      if (given.kind === "option" && !question.options.some((option) => option.id === given.id)) {
        throw new Error(`fake host: the question has no option "${given.id}"`);
      }
      return AnswerSchema.parse(given);
    } finally {
      asking.set(session.id, (asking.get(session.id) ?? 1) - 1);
    }
  };

  const exec = async (command: string, options: ExecOptions): Promise<ExecOutcome> => {
    const run = scripted(script.exec, "exec");
    const done = await unlessAborted(options.signal, () => run(command, options));
    if (done === ABORTED) {
      return { kind: "ran", exitCode: null, output: "", ms: 0, timedOut: false };
    }
    const { exitCode = 0, output = "", ms = 0, refused = false } = done;
    if (refused) return { kind: "refused" };
    if (ms > options.timeoutMs) {
      return { kind: "ran", exitCode: null, output, ms: options.timeoutMs, timedOut: true };
    }
    return { kind: "ran", exitCode, output, ms, timedOut: false };
  };

  const createHelper = async <T>(options: HelperOptions<T>): Promise<HelperResult<T>> => {
    const run = scripted(script.createHelper, "createHelper");
    const done = await unlessAborted(options.signal, () => run(options));
    if (done === ABORTED) return { kind: "aborted" };
    const model = options.model ?? done.model;
    return { ...helperResult(options, done), ...(model === undefined ? {} : { model }) };
  };

  const host: HostPort = {
    onUserPrompt: async (fn) => hold("onUserPrompt", [fn]),
    onToolBefore: async (fn) => hold("onToolBefore", [fn]),
    onToolAfter: async (fn) => hold("onToolAfter", [fn]),
    onIdle: async (fn) => hold("onIdle", [fn]),
    onRunEnd: async (fn) => hold("onRunEnd", [fn]),
    onUsage: async (fn) => hold("onUsage", [fn]),
    registerAgent: async (agent) => {
      log({ method: "registerAgent", args: [agent] });
      const parsed = AgentDefSchema.parse(agent);
      const held = [...live.registerAgent].map(([agent]) => agent);
      if (held.some((agent) => agent.id === parsed.id)) {
        throw new Error(`fake host: agent "${parsed.id}" is already registered`);
      }
      if (parsed.default && parsed.mode !== "primary") {
        throw new Error(`fake host: agent "${parsed.id}" is no primary agent, so no default`);
      }
      const other = parsed.default && held.find((agent) => agent.default);
      if (other) throw new Error(`fake host: agent "${other.id}" is already the default`);
      return hold("registerAgent", [parsed]);
    },
    transformAgent: async (id, fn) => {
      log({ method: "transformAgent", args: [id, fn] });
      return hold("transformAgent", [id, fn]);
    },
    registerCommand: async (command) => {
      log({ method: "registerCommand", args: [command] });
      shown.push(command.description);
      return hold("registerCommand", [command]);
    },
    postNotice: async (session, notice) => {
      log({ method: "postNotice", args: [session, notice] });
      const { label, text } = NoticeSchema.parse(notice);
      shown.push(label);
      read.push(text);
    },
    ask: (session, question, options) => {
      log({ method: "ask", args: [session, question, options] });
      return ask(session, question, options.signal);
    },
    createHelper: (options) => {
      log({ method: "createHelper", args: [options] });
      read.push(options.prompt, options.submit.description);
      return createHelper(options);
    },
    exec: (command, options) => {
      log({ method: "exec", args: [command, options] });
      return exec(command, options);
    },
    hasOpenQuestion: async (session) =>
      (asking.get(session.id) ?? 0) > 0 || agentAsking.has(session.id),
    activeGoal: async (session) => goals.get(session.id),
    topAgent: async (session) => scripted(script.topAgent, "topAgent")(session),
  };

  const emitUserPrompt = async (prompt: UserPrompt) => {
    const p = UserPromptSchema.parse(prompt);
    for (const [fn] of [...live.onUserPrompt]) await fn(p);
  };

  const driver: FakeDriver = {
    calls,
    shown,
    read,
    script,
    live: () =>
      Object.fromEntries(
        Object.entries(live).map(([method, held]) => [method, held.size])
      ) as Record<Registration, number>,
    emitUserPrompt,
    emitCommand: async (name, typed, prompt) => {
      const held = [...live.registerCommand].find(([command]) => command.name === name);
      if (!held) throw new Error(`fake host: OMH has no command "${name}"`);
      const [{ agent, text }] = held;
      const sent = text(typed);
      read.push(sent);
      await emitUserPrompt({ ...prompt, text: sent, agent });
    },
    emitToolBefore: async (input, signal = new AbortController().signal) => {
      const call = ToolCallSchema.parse(input);
      const changes: ToolChange[] = [];
      for (const [fn] of [...live.onToolBefore]) {
        let change: ToolChange | undefined;
        try {
          change = await fn(call, signal);
        } catch (error) {
          if (!(error instanceof ToolRefusal)) throw error;
          read.push(error.message);
          return { kind: "refused", reason: error.message };
        }
        if (change) changes.push(shellChange(call, change));
      }
      return allowed(call, changes);
    },
    emitToolAfter: async (call, result) => {
      const c = ToolCallSchema.parse(call);
      const r = ToolResultSchema.parse({ ...result, pipefail: piped.delete(deliveryKey(c)) });
      for (const [fn] of [...live.onToolAfter]) await fn(c, r);
    },
    emitIdle: async (idle, signal = new AbortController().signal) => {
      const i = IdleSchema.parse(idle);
      for (const [fn] of [...live.onIdle]) await fn(i, signal);
    },
    emitRunEnd: async (session) => {
      for (const [fn] of [...live.onRunEnd]) await fn(session);
    },
    emitUsage: async (usage) => {
      const u = UsageUpdateSchema.parse(usage);
      for (const [fn] of [...live.onUsage]) await fn(u);
    },
    agent: (id, base) => {
      let agent = [...live.registerAgent].find(([held]) => held.id === id)?.[0] ?? base;
      for (const [target, fn] of live.transformAgent) {
        if (agent && target === id) agent = AgentDefSchema.parse(fn(agent));
      }
      return agent;
    },
    setOpenQuestion: (session, open) => {
      if (open) agentAsking.add(session.id);
      else agentAsking.delete(session.id);
    },
    setGoal: (session, goal) => {
      if (goal) goals.set(session.id, goal);
      else goals.delete(session.id);
    },
    setPipefail: (supported) => {
      pipefailSupported = supported;
    },
  };

  return { host, driver };
}

function scripted<F>(fn: F | undefined, method: string): F {
  if (!fn)
    throw new Error(`fake host: ${method}() is not scripted: pass a script to createFakeHost`);
  return fn;
}

function helperResult<T>(options: HelperOptions<T>, done: FakeHelper): HelperResult<T> {
  if ((done.ms ?? 0) > options.timeoutMs) return { kind: "timedOut" };
  let refused = 0;
  for (const payload of done.submits ?? []) {
    const submitted = options.submit.schema.safeParse(payload);
    if (submitted.success) return { kind: "submitted", value: submitted.data };
    refused += 1;
    if (refused >= options.submit.maxInvalid) {
      return { kind: "failed", reason: `the schema refused ${refused} submits` };
    }
  }
  return { kind: "failed", reason: "the helper ended without a valid submit" };
}

/** The adapter changes a shell call's input only, so a change to any other call is a bug. */
function shellChange(call: ToolCall, change: ToolChange): ToolChange {
  if (call.kind !== "shell") {
    throw new Error(`fake host: only a shell call can be changed, not "${call.tool}"`);
  }
  return ToolChangeSchema.parse(change);
}

/** Settles with `work`, or with `ABORTED` once `signal` aborts, whichever comes first. */
async function unlessAborted<T>(
  signal: AbortSignal,
  work: () => T | Promise<T>
): Promise<T | typeof ABORTED> {
  if (signal.aborted) return ABORTED;
  let onAbort = () => {};
  const aborted = new Promise<typeof ABORTED>((resolve) => {
    onAbort = () => resolve(ABORTED);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work(), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
