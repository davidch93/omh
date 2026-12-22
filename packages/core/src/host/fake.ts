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
  CommandSchema,
  type ContextEntry,
  deliveryKey,
  type ExecOptions,
  type ExecResult,
  type Goal,
  type HelperOptions,
  type HelperResult,
  type Idle,
  IdleSchema,
  type ModelRequest,
  ModelRequestSchema,
  NoticeSchema,
  type Question,
  QuestionSchema,
  type Release,
  type SessionRef,
  SessionRefSchema,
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
type Query = "hasOpenQuestion" | "activeGoal" | "lastReply";
type Logged = Exclude<keyof HostPort, `on${string}` | Query>;
export type FakeCall = { [M in Logged]: { method: M; args: Parameters<HostPort[M]> } }[Logged];

/** What a scripted command did. Left out: exit 0, no output, 0 ms. */
export interface FakeExec {
  exitCode?: number | null;
  output?: string;
  /** Reported, never waited: past `timeoutMs`, the run times out. */
  ms?: number;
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
  /** Read at each call, so a test may change it midway. An unscripted call rejects. */
  readonly script: FakeScripts;
  /** Unreleased registrations, by method. */
  live(): Record<Registration, number>;
  emitUserPrompt(prompt: UserPrompt): Promise<void>;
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
  /**
   * Each handler gets the previous one's result. One that writes back what `ModelRequest` forbids
   * throws: an entry added, moved or reshaped, any text changed but a tool's output, or anything
   * dropped but reasoning, oldest first.
   */
  emitContext(request: ModelRequest): ModelRequest;
  emitCompaction(session: SessionRef): Promise<void>;
  emitUsage(usage: UsageUpdate): Promise<void>;
  /** Resolves to the command's reply. */
  runCommand(session: SessionRef, name: string, args?: string): Promise<string>;
  /** The agent OMH registered under `id`, else `base`, with every live transform applied in order. */
  agent(id: AgentId, base?: AgentDef): AgentDef | undefined;
  /** A question the agent asked the user, which `hasOpenQuestion` counts beside OMH's own. */
  setOpenQuestion(session: SessionRef, open: boolean): void;
  setGoal(session: SessionRef, goal: Goal | undefined): void;
  /** What `lastReply` returns for the session: "" until set. */
  setReply(session: SessionRef, text: string): void;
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
  const live: { [K in Registration]: Set<Parameters<HostPort[K]>> } = {
    onUserPrompt: new Set(),
    onToolBefore: new Set(),
    onToolAfter: new Set(),
    onIdle: new Set(),
    onContext: new Set(),
    onCompaction: new Set(),
    onUsage: new Set(),
    registerCommand: new Set(),
    registerAgent: new Set(),
    transformAgent: new Set(),
  };
  const asking = new Map<string, number>();
  const agentAsking = new Set<string>();
  const goals = new Map<string, Goal>();
  const replies = new Map<string, string>();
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

  const exec = async (command: string, options: ExecOptions): Promise<ExecResult> => {
    const run = scripted(script.exec, "exec");
    const done = await unlessAborted(options.signal, () => run(command, options));
    if (done === ABORTED) return { exitCode: null, output: "", ms: 0, timedOut: false };
    const { exitCode = 0, output = "", ms = 0 } = done;
    if (ms > options.timeoutMs) {
      return { exitCode: null, output, ms: options.timeoutMs, timedOut: true };
    }
    return { exitCode, output, ms, timedOut: false };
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
    onContext: async (fn) => hold("onContext", [fn]),
    onCompaction: async (fn) => hold("onCompaction", [fn]),
    onUsage: async (fn) => hold("onUsage", [fn]),
    registerCommand: async (command, fn) => {
      log({ method: "registerCommand", args: [command, fn] });
      const parsed = CommandSchema.parse(command);
      if ([...live.registerCommand].some(([held]) => held.name === parsed.name)) {
        throw new Error(`fake host: /${parsed.name} is already registered`);
      }
      return hold("registerCommand", [parsed, fn]);
    },
    registerAgent: async (agent) => {
      log({ method: "registerAgent", args: [agent] });
      const parsed = AgentDefSchema.parse(agent);
      if ([...live.registerAgent].some(([held]) => held.id === parsed.id)) {
        throw new Error(`fake host: agent "${parsed.id}" is already registered`);
      }
      return hold("registerAgent", [parsed]);
    },
    transformAgent: async (id, fn) => {
      log({ method: "transformAgent", args: [id, fn] });
      return hold("transformAgent", [id, fn]);
    },
    postNotice: async (session, notice) => {
      log({ method: "postNotice", args: [session, notice] });
      NoticeSchema.parse(notice);
    },
    setPinned: async (session, key, text) =>
      log({ method: "setPinned", args: [session, key, text] }),
    clearPinned: async (session, key) => log({ method: "clearPinned", args: [session, key] }),
    ask: (session, question, options) => {
      log({ method: "ask", args: [session, question, options] });
      return ask(session, question, options.signal);
    },
    interrupt: async (session) => log({ method: "interrupt", args: [session] }),
    createHelper: (options) => {
      log({ method: "createHelper", args: [options] });
      return createHelper(options);
    },
    exec: (command, options) => {
      log({ method: "exec", args: [command, options] });
      return exec(command, options);
    },
    hasOpenQuestion: async (session) =>
      (asking.get(session.id) ?? 0) > 0 || agentAsking.has(session.id),
    activeGoal: async (session) => goals.get(session.id),
    lastReply: async (session) => replies.get(session.id) ?? "",
  };

  const driver: FakeDriver = {
    calls,
    script,
    live: () =>
      Object.fromEntries(
        Object.entries(live).map(([method, held]) => [method, held.size])
      ) as Record<Registration, number>,
    emitUserPrompt: async (prompt) => {
      const p = UserPromptSchema.parse(prompt);
      for (const [fn] of [...live.onUserPrompt]) await fn(p);
    },
    emitToolBefore: async (input, signal = new AbortController().signal) => {
      const call = ToolCallSchema.parse(input);
      const changes: ToolChange[] = [];
      for (const [fn] of [...live.onToolBefore]) {
        let change: ToolChange | undefined;
        try {
          change = await fn(call, signal);
        } catch (error) {
          if (error instanceof ToolRefusal) return { kind: "refused", reason: error.message };
          throw error;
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
    emitContext: (input) => {
      let request = ModelRequestSchema.parse(input);
      for (const [fn] of [...live.onContext]) {
        request = writtenBack(request, ModelRequestSchema.parse(fn(request)));
      }
      return request;
    },
    emitCompaction: async (session) => {
      const s = SessionRefSchema.parse(session);
      for (const [fn] of [...live.onCompaction]) await fn(s);
    },
    emitUsage: async (usage) => {
      const u = UsageUpdateSchema.parse(usage);
      for (const [fn] of [...live.onUsage]) await fn(u);
    },
    runCommand: async (session, name, args = "") => {
      const command = [...live.registerCommand].find(([held]) => held.name === name);
      if (!command) throw new Error(`fake host: no live command /${name}`);
      return command[1](SessionRefSchema.parse(session), args);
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
    setReply: (session, text) => {
      replies.set(session.id, text);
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

/** The adapter writes back by entry id: a tool entry's new output, or reasoning dropped oldest first. */
function writtenBack(before: ModelRequest, after: ModelRequest): ModelRequest {
  const kept = new Map<string, ContextEntry>();
  let from = 0;
  for (const entry of after.entries) {
    const at = before.entries.findIndex((held, i) => i >= from && held.id === entry.id);
    const held = before.entries[at];
    if (!held || !sameShape(held, entry)) {
      throw new Error(
        `fake host: an onContext handler added, moved or reshaped entry "${entry.id}"`
      );
    }
    kept.set(held.id, entry);
    from = at + 1;
  }
  let reasoningKept = false;
  for (const held of before.entries) {
    const entry = kept.get(held.id);
    if (!entry) {
      dropped(held, reasoningKept);
      continue;
    }
    if (held.kind === "reasoning") reasoningKept = true;
    if (held.kind !== "tool" && "text" in entry && entry.text !== held.text) {
      throw new Error(
        `fake host: an onContext handler changed ${held.kind} entry "${held.id}": only a tool output can change`
      );
    }
  }
  return after;
}

function dropped(entry: ContextEntry, reasoningKept: boolean): void {
  if (entry.kind !== "reasoning") {
    throw new Error(
      `fake host: an onContext handler dropped ${entry.kind} entry "${entry.id}": only reasoning can go`
    );
  }
  if (reasoningKept) {
    throw new Error(
      `fake host: an onContext handler dropped reasoning entry "${entry.id}" but kept older reasoning`
    );
  }
}

function sameShape(a: ContextEntry, b: ContextEntry): boolean {
  if (a.kind === "tool" && b.kind === "tool") {
    return (
      a.step === b.step && a.callId === b.callId && a.callKind === b.callKind && a.tool === b.tool
    );
  }
  return a.kind === b.kind && a.step === b.step;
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
