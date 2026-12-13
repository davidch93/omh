// `onContext` and `onCompaction` on the host's `context` and `compaction` hooks (#7): each request
// in OMH's words, which messages and parts become `ContextEntry`s, and how a handler's result is
// written back onto the request the host sends.
import {
  type ContextEntry,
  type HostPort,
  ModelRequestSchema,
  type Release,
  type SessionRef,
} from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { SessionContext } from "@opencode/plugin/promise/session";
import type { SubmitTool } from "../helpers";
import { withHostSafety } from "../safety";
import { released } from "../shared";
import { callId, kindOf, SUBMIT_TOOL } from "../vocabulary";
import { createHandlers, type HookDeps } from "./handlers";

export interface ContextHookDeps extends Omit<HookDeps, "listen"> {
  /** The `submit` tool a live helper's session sees; no other session sees one. */
  submitFor(session: string): SubmitTool | undefined;
}

export type ContextHooksPort = Pick<HostPort, "onContext" | "onCompaction"> & {
  /** `context`, held while a helper lives, so only its session sees `submit`. */
  holdContext(): Promise<Release>;
};

export function createContextHooks(
  host: Pick<Plugin.Context, "session">,
  deps: ContextHookDeps
): ContextHooksPort {
  const { sessions, validate, log } = deps;

  const onContext = (p: SessionContext) =>
    withHostSafety(log, "context", undefined, async () => {
      log("context", { session: p.sessionID, messages: p.messages.length });
      // A project's rules may allow `submit` everywhere, so the request decides where it exists.
      const submit = deps.submitFor(p.sessionID);
      if (submit) p.tools[SUBMIT_TOOL] = submit as SessionContext["tools"][string];
      else delete p.tools[SUBMIT_TOOL];
      if (requests.size === 0) return;
      const read = readRequest(p.messages, await sessions.ref(p.sessionID));
      const request = validate("context", ModelRequestSchema, read);
      if (!request) return;
      let result = request;
      for (const fn of requests.list()) result = fn(result);
      read.write(result.entries);
    });

  const onCompaction = (p: { sessionID: string }) =>
    withHostSafety(log, "compaction", undefined, async () => {
      log("compaction", { session: p.sessionID });
      if (compactions.size === 0) return;
      const session = await sessions.ref(p.sessionID);
      await compactions.each((fn) => fn(session));
    });

  const requests = createHandlers("onContext", log, () =>
    released(host.session.hook("context", onContext))
  );
  const compactions = createHandlers("onCompaction", log, () =>
    released(host.session.hook("compaction", onCompaction))
  );
  return {
    onContext: requests.add,
    onCompaction: compactions.add,
    holdContext: requests.hold,
  };
}

/** A model message as the context hook carries it, reduced to what OMH reads. */
export interface HostMessage {
  readonly id?: string | undefined;
  readonly role: string;
  readonly content: readonly unknown[] | string;
}

interface Part {
  readonly type?: unknown;
  readonly text?: unknown;
  readonly id?: unknown;
  readonly name?: unknown;
  readonly result?: unknown;
}

/** Where an entry came from, so a change to it lands on the part the host sends. */
interface Place {
  message: HostMessage;
  part: Part;
}

export interface ReadRequest {
  session: SessionRef;
  entries: ContextEntry[];
  /**
   * Writes back what a handler may change: a tool entry's output, and each reasoning entry it
   * dropped. Everything else stays as the host built it.
   */
  write(entries: readonly ContextEntry[]): void;
}

/**
 * User and assistant text, reasoning and tool outputs become entries; `system` messages and every
 * other part stay out. `step` counts the assistant messages so far, and a tool message belongs to
 * the assistant message before it, which also holds the call its `callId` names. After a
 * compaction the request starts at the summary, so the count starts again there.
 */
export function readRequest(messages: readonly HostMessage[], session: SessionRef): ReadRequest {
  const entries: ContextEntry[] = [];
  const places = new Map<string, Place>();
  let step = 0;
  let caller: string | undefined;
  messages.forEach((message, i) => {
    if (typeof message.content === "string") return;
    const handle = message.id ?? `#${i}`;
    if (message.role === "assistant") {
      step += 1;
      caller = handle;
    }
    message.content.forEach((value, j) => {
      const part = value as Part;
      const entry = toEntry(message.role, part, { id: `${handle}:${j}`, step, caller });
      if (!entry) return;
      entries.push(entry);
      places.set(entry.id, { message, part });
    });
  });
  return { session, entries, write: (result) => write(entries, result, places) };
}

function toEntry(
  role: string,
  part: Part,
  at: { id: string; step: number; caller: string | undefined }
): ContextEntry | undefined {
  const { id, step } = at;
  const text = typeof part.text === "string" ? part.text : undefined;
  if (role === "user" && part.type === "text" && text !== undefined) {
    return { kind: "user", id, step, text };
  }
  if (role === "assistant" && part.type === "text" && text !== undefined) {
    return { kind: "assistant", id, step, text };
  }
  if (role === "assistant" && part.type === "reasoning" && text !== undefined) {
    return { kind: "reasoning", id, step, text };
  }
  if (role !== "tool" || part.type !== "tool-result" || at.caller === undefined) return undefined;
  if (typeof part.id !== "string" || typeof part.name !== "string") return undefined;
  const call = callId(at.caller, part.id);
  const output = outputOf(part.result);
  return {
    kind: "tool",
    id: call,
    step,
    callId: call,
    callKind: kindOf(part.name).kind,
    tool: part.name,
    output,
  };
}

function write(
  before: readonly ContextEntry[],
  after: readonly ContextEntry[],
  places: ReadonlyMap<string, Place>
): void {
  const result = new Map(after.map((entry) => [entry.id, entry]));
  const dropped = new Set<Part>();
  for (const entry of before) {
    const place = places.get(entry.id);
    const changed = result.get(entry.id);
    if (!place) continue;
    if (entry.kind === "reasoning" && !changed) dropped.add(place.part);
    if (entry.kind === "tool" && changed?.kind === "tool" && changed.output !== entry.output) {
      // The host sends the objects the hook leaves, as spike #7 measured.
      (place.part as { result: unknown }).result = { type: "text", value: changed.output };
    }
  }
  if (dropped.size === 0) return;
  for (const message of new Set([...places.values()].map((place) => place.message))) {
    if (typeof message.content === "string") continue;
    const content = message.content.filter((part) => !dropped.has(part as Part));
    if (content.length < message.content.length)
      (message as unknown as { content: unknown[] }).content = content;
  }
}

/** A tool result's text, as the model reads it. */
function outputOf(result: unknown): string {
  if (typeof result !== "object" || result === null) return "";
  const { type, value } = result as { type?: unknown; value?: unknown };
  if (type === "content" && Array.isArray(value)) {
    return value.flatMap((part) => (typeof part?.text === "string" ? [part.text] : [])).join("\n");
  }
  if (typeof value === "string") return value;
  return value === undefined ? "" : JSON.stringify(value);
}
