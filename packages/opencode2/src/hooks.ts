// The host's hooks and events that reach OMH's handlers. Each host hook is registered once, while
// any handler needs it, and fans out to the handlers in registration order, as the fake host does.
import {
  type HostPort,
  IdleSchema,
  ModelRequestSchema,
  type Release,
  type ToolCall,
  ToolChangeSchema,
  ToolRefusal,
  ToolResultSchema,
  UsageUpdateSchema,
  UserPromptSchema,
} from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { SessionContext, SessionPrompt } from "@opencode/plugin/promise/session";
import type { ToolHooks } from "@opencode/plugin/promise/tool";
import { readRequest } from "./context";
import type { Log } from "./debug";
import type { EventOf, Listener } from "./events";
import { hookIdle, type SessionIdle } from "./experimental";
import type { LiveHelpers } from "./helpers";
import { createValidator, describe, withHostSafety, withRefusals } from "./safety";
import { createInFlight, type Sessions } from "./sessions";
import { both, once, remember, shared } from "./shared";
import {
  callId,
  countJobs,
  DEFAULT_SHELL_TIMEOUT_MS,
  kindOf,
  type ShellArgs,
  SUBMIT_TOOL,
  shellArgs,
  type ToolOutcome,
  toToolCall,
  toToolResult,
} from "./vocabulary";

type Host = Pick<Plugin.Context, "session" | "tool">;
type Before = ToolHooks["execute.before"];
type After = ToolHooks["execute.after"];
type Handler<K extends keyof HostPort> = Parameters<HostPort[K]>[0];

export type Inbound = Pick<
  HostPort,
  | "onUserPrompt"
  | "onToolBefore"
  | "onToolAfter"
  | "onIdle"
  | "onContext"
  | "onCompaction"
  | "onUsage"
> & {
  /** `execute.before`, held for a reason besides a handler: a helper or an allowlisted agent. */
  holdToolBefore(): Promise<Release>;
  /** `context`, held while a helper lives, so only its session sees `submit`. */
  holdContext(): Promise<Release>;
};

export interface InboundDeps {
  sessions: Sessions;
  listen: (listener: Listener) => Promise<Release>;
  helpers: Pick<LiveHelpers, "isLive" | "submitFor">;
  /** Whether OMH gives this agent's shell as an allowlist. */
  allowlisted: (agent: string) => boolean;
  log: Log;
}

/** Calls read before they ran, kept for their result: past it, a result reads its call again. */
const CALLS_KEPT = 256;

/** What the agent reads when OMH refuses to send its shell to the background. */
export const BACKGROUND_REFUSAL =
  "OMH: this agent may not leave a shell running in the background. Run it in the foreground.";

export function createInbound(host: Host, deps: InboundDeps): Inbound {
  const { sessions, listen, helpers, log } = deps;
  const validate = createValidator(log);
  const handlers = {
    prompt: new Set<Handler<"onUserPrompt">>(),
    before: new Set<Handler<"onToolBefore">>(),
    after: new Set<Handler<"onToolAfter">>(),
    idle: new Set<Handler<"onIdle">>(),
    context: new Set<Handler<"onContext">>(),
    compaction: new Set<Handler<"onCompaction">>(),
    usage: new Set<Handler<"onUsage">>(),
  };
  const toolCalls = createInFlight();
  const stops = createInFlight();
  const unknownTools = new Set<string>();
  /**
   * Each call as `onToolBefore` read it, so its result reaches `onToolAfter` with the same call and
   * no host call: the session may have moved in between, by a parallel call in the same step.
   */
  const ran = new Map<string, ToolCall>();
  const ranKey = (p: Before | After) => `${p.sessionID} ${callId(p.messageID, p.id)}`;

  /** Each handler runs on its own: one that throws is logged, and the next still runs. */
  const each = async <F>(name: string, set: ReadonlySet<F>, call: (fn: F) => unknown) => {
    for (const fn of [...set]) await withHostSafety(log, name, undefined, () => call(fn));
  };

  const readCall = async (p: Before | After) => {
    const { kind, known } = kindOf(p.tool);
    if (!known && !unknownTools.has(p.tool)) {
      unknownTools.add(p.tool);
      log("unknown tool", { tool: p.tool, kind });
    }
    const facts = await sessions.facts(p.sessionID);
    return toToolCall(p, facts.ref, facts.directory, validate);
  };

  // An interrupt ends the run, but the host never tells a hook it awaits (#5, #6).
  const holdInterrupts = shared(() =>
    listen((event) => {
      if (event.type !== "session.execution.interrupted") return;
      toolCalls.abort(event.data.sessionID);
      stops.abort(event.data.sessionID);
    })
  );

  const onPrompt = (p: SessionPrompt) =>
    withHostSafety(log, "prompt", undefined, async () => {
      log("prompt", { session: p.sessionID, message: p.messageID });
      if (handlers.prompt.size === 0) return;
      const facts = await sessions.facts(p.sessionID);
      const agent = await sessions.agentOf(facts);
      const input = { id: p.messageID, session: facts.ref, text: p.prompt.text, agent };
      const prompt = validate("prompt", UserPromptSchema, input);
      if (prompt) await each("onUserPrompt", handlers.prompt, (fn) => fn(prompt));
    });

  /** A `ToolRefusal` refuses the call; any other throw is logged, and changes nothing. */
  const changeFrom = async (fn: Handler<"onToolBefore">, call: ToolCall, signal: AbortSignal) => {
    try {
      const change = await fn(call, signal);
      return change && validate("tool change", ToolChangeSchema, change);
    } catch (error) {
      if (error instanceof ToolRefusal) throw error;
      log("error", { hook: "onToolBefore", error: describe(error) });
      return undefined;
    }
  };

  const onToolBefore = (p: Before) => withRefusals(log, "tool.before", () => toolBefore(p));

  const toolBefore = async (p: Before) => {
    log("tool.before", { session: p.sessionID, tool: p.tool, call: callId(p.messageID, p.id) });
    const args = shellArgs(p);
    // No permission sees `background`, so the hook refuses it where an allowlist holds (#8).
    if (args?.background && (helpers.isLive(p.sessionID) || deps.allowlisted(p.agent))) {
      throw new ToolRefusal(BACKGROUND_REFUSAL);
    }
    if (handlers.before.size === 0) return;
    // Started before the call is read, so an interrupt during the read still reaches the handlers.
    const { signal, end } = toolCalls.start(p.sessionID);
    try {
      const call = await readCall(p);
      if (!call) return;
      raiseTimeout(p, args, await timeoutsFor(call, signal));
      if (handlers.after.size > 0) remember(ran, ranKey(p), call, CALLS_KEPT);
    } finally {
      end();
    }
  };

  /** Each handler in turn, under a signal the session's interrupt aborts: the timeouts they ask. */
  const timeoutsFor = async (call: ToolCall, signal: AbortSignal): Promise<number[]> => {
    const timeouts: number[] = [];
    for (const fn of [...handlers.before]) {
      const change = await changeFrom(fn, call, signal);
      if (change) timeouts.push(change.timeoutMs);
    }
    return timeouts;
  };

  /**
   * The host runs the input the hook leaves, and its shell reads `timeout` without a cap (#5). A
   * timeout for another tool is a bug in OMH, so it changes nothing.
   */
  const raiseTimeout = (p: Before, args: ShellArgs | undefined, timeouts: readonly number[]) => {
    if (timeouts.length === 0) return;
    if (!args) return log("error", { hook: "onToolBefore", error: `a timeout for ${p.tool}` });
    const longest = Math.max(...timeouts);
    if (args.background || longest <= (args.timeout || DEFAULT_SHELL_TIMEOUT_MS)) return;
    p.input = { ...(p.input as object), timeout: longest };
  };

  const onToolAfter = (p: After) =>
    withHostSafety(log, "tool.after", undefined, async () => {
      const outcome: ToolOutcome =
        p.status === "completed"
          ? { status: p.status, result: p.result }
          : { status: p.status, error: p.error };
      const result = toToolResult(kindOf(p.tool).kind, outcome, validate);
      const call = callId(p.messageID, p.id);
      log("tool.after", { session: p.sessionID, tool: p.tool, call, exitCode: result?.exitCode });
      const key = ranKey(p);
      const seen = ran.get(key);
      ran.delete(key);
      if (handlers.after.size === 0 || !result) return;
      const parsed = validate("tool result", ToolResultSchema, result);
      const toolCall = seen ?? (await readCall(p));
      if (parsed && toolCall)
        await each("onToolAfter", handlers.after, (fn) => fn(toolCall, parsed));
    });

  const onIdle = (p: SessionIdle) =>
    withHostSafety(log, "idle", undefined, async () => {
      // Within a run, one session's stops come one at a time, so a stop that finds an older hook
      // still running proves the user interrupted that run, even before the event says so (#6).
      stops.abort(p.sessionID);
      const { signal, end } = stops.start(p.sessionID);
      try {
        log("idle", { session: p.sessionID, jobs: p.background.length });
        if (handlers.idle.size === 0) return;
        const facts = await sessions.facts(p.sessionID);
        const agent = await sessions.agentOf(facts);
        const background = countJobs(p.sessionID, p.background);
        const idle = validate("idle", IdleSchema, { session: facts.ref, agent, background });
        if (idle) await each("onIdle", handlers.idle, (fn) => fn(idle, signal));
      } finally {
        end();
      }
    });

  const onContext = (p: SessionContext) =>
    withHostSafety(log, "context", undefined, async () => {
      log("context", { session: p.sessionID, messages: p.messages.length });
      // A project's rules may allow `submit` everywhere, so the request decides where it exists.
      const submit = helpers.submitFor(p.sessionID);
      if (submit) p.tools[SUBMIT_TOOL] = submit as SessionContext["tools"][string];
      else delete p.tools[SUBMIT_TOOL];
      if (handlers.context.size === 0) return;
      const read = readRequest(p.messages, await sessions.ref(p.sessionID));
      const request = validate("context", ModelRequestSchema, read);
      if (!request) return;
      let result = request;
      for (const fn of [...handlers.context]) result = fn(result);
      read.write(result.entries);
    });

  const onCompaction = (p: { sessionID: string }) =>
    withHostSafety(log, "compaction", undefined, async () => {
      log("compaction", { session: p.sessionID });
      if (handlers.compaction.size === 0) return;
      const session = await sessions.ref(p.sessionID);
      await each("onCompaction", handlers.compaction, (fn) => fn(session));
    });

  // Reports are running totals, so they are handed on in the order the stream gave them.
  let reported = Promise.resolve();
  const onUsage = async (event: EventOf<"session.usage.updated">) => {
    const { sessionID, tokens, cost } = event.data;
    if (!(await sessions.owns(sessionID))) return;
    log("usage", { session: sessionID, tokens, cost });
    const usage = validate("usage", UsageUpdateSchema, {
      session: await sessions.ref(sessionID),
      input: tokens.input + tokens.cache.write,
      cacheRead: tokens.cache.read,
      output: tokens.output + tokens.reasoning,
      usd: cost,
    });
    if (usage) await each("onUsage", handlers.usage, (fn) => fn(usage));
  };

  const hook = async (registration: Promise<{ dispose: () => Promise<void> }>) => {
    const { dispose } = await registration;
    return dispose;
  };
  const held = {
    prompt: shared(() => hook(host.session.hook("prompt", onPrompt))),
    before: shared(() =>
      both(holdInterrupts, () => hook(host.tool.hook("execute.before", onToolBefore)))
    ),
    after: shared(() => hook(host.tool.hook("execute.after", onToolAfter))),
    idle: shared(() => both(holdInterrupts, () => hookIdle(host.session, onIdle))),
    context: shared(() => hook(host.session.hook("context", onContext))),
    compaction: shared(() => hook(host.session.hook("compaction", onCompaction))),
    usage: shared(() =>
      listen((event) => {
        if (event.type === "session.moved") sessions.moved(event.data.sessionID);
        if (event.type !== "session.usage.updated") return;
        reported = reported.then(() =>
          withHostSafety(log, "usage", undefined, () => onUsage(event))
        );
      })
    ),
  };

  /** Adds `fn` while the host registration it needs is held. */
  const add = async <F>(set: Set<F>, hold: () => Promise<Release>, fn: F): Promise<Release> => {
    set.add(fn);
    try {
      const release = await hold();
      return once(async () => {
        set.delete(fn);
        await release();
      });
    } catch (error) {
      set.delete(fn);
      throw error;
    }
  };

  return {
    onUserPrompt: (fn) => add(handlers.prompt, held.prompt, fn),
    onToolBefore: (fn) => add(handlers.before, held.before, fn),
    onToolAfter: (fn) => add(handlers.after, held.after, fn),
    onIdle: (fn) => add(handlers.idle, held.idle, fn),
    onContext: (fn) => add(handlers.context, held.context, fn),
    onCompaction: (fn) => add(handlers.compaction, held.compaction, fn),
    onUsage: (fn) => add(handlers.usage, held.usage, fn),
    holdToolBefore: held.before,
    holdContext: held.context,
  };
}
