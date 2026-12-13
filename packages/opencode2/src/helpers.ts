// `createHelper` on OpenCode 2.5.1, as spike #8's "What OMH does with a helper" sets out: a session
// with no host parent, read-only through its own rules, answering through one `submit` tool.
import type { HelperOptions, HelperResult, Release } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import { z } from "zod";
import type { Log } from "./debug";
import type { HostEvent, Listener } from "./events";
import { helperRules } from "./rules";
import { describe, messageOf } from "./safety";
import { helperMetadata, type Sessions } from "./sessions";
import { shared } from "./shared";
import { modelRef, SUBMIT_TOOL } from "./vocabulary";

type Host = Pick<Plugin.Context, "session" | "tool" | "location">;

/** What a live helper's requests show the model as `submit`. */
export interface SubmitTool {
  description: string;
  input: Record<string, unknown>;
}

export interface Live {
  submit: SubmitTool;
  /** Parses a submit: accepted, or the issues to show the helper and whether that was its last. */
  take(input: unknown): { kind: "accepted" } | { kind: "refused"; issues: string; spent: boolean };
}

/**
 * The helpers alive now, by session. `createHelpers` adds and removes them; the hooks read them, to
 * show `submit` and to refuse a background shell.
 */
export interface LiveHelpers {
  /** The `submit` tool a live helper's session sees; no other session sees one. */
  submitFor(session: string): SubmitTool | undefined;
  isLive(session: string): boolean;
  get(session: string): Live | undefined;
  add(session: string, helper: Live): void;
  delete(session: string): void;
}

export function createLiveHelpers(): LiveHelpers {
  const live = new Map<string, Live>();
  return {
    submitFor: (session) => live.get(session)?.submit,
    isLive: (session) => live.has(session),
    get: (session) => live.get(session),
    add: (session, helper) => {
      live.set(session, helper);
    },
    delete: (session) => {
      live.delete(session);
    },
  };
}

export type CreateHelper = <T>(options: HelperOptions<T>) => Promise<HelperResult<T>>;

/** The longest delay a timer takes; a longer one would fire at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export function createHelpers(
  host: Host,
  deps: {
    live: LiveHelpers;
    sessions: Pick<Sessions, "rememberHelper">;
    listen: (listener: Listener) => Promise<Release>;
    /** The hooks a helper needs while it lives: `context` for its `submit`, `execute.before`. */
    holdHooks: () => Promise<Release>;
    log: Log;
  }
): CreateHelper {
  const { live } = deps;

  const holdTool = shared(async () => {
    const registration = await host.tool.transform((editor) =>
      editor.add({
        name: SUBMIT_TOOL,
        // The context hook shows each helper its own description and schema.
        description: "Submit your answer.",
        input: z.looseObject({}),
        options: { codemode: false },
        execute: async (input, context) => {
          const helper = live.get(context.sessionID);
          if (!helper) throw new Error(NOT_A_HELPER);
          const taken = helper.take(input);
          if (taken.kind === "accepted") return { content: ACCEPTED };
          throw new Error(submitRefusal(taken.issues, taken.spent));
        },
      })
    );
    return () => registration.dispose();
  });

  /** Removal, unlike an interrupt or archiving, also kills any job the helper left (#8). */
  const remove = async (session: string) => {
    live.delete(session);
    await host.session.remove({ sessionID: session }).catch((error: unknown) => {
      deps.log("error", { hook: "createHelper", error: describe(error) });
    });
  };

  const create = async <T>(options: HelperOptions<T>): Promise<HelperResult<T>> => {
    if (options.signal.aborted) return { kind: "aborted" };
    const ready = prepare(options);
    if (ready.kind === "failed") return ready;
    const run = settleOnce(options);
    const held: Release[] = [];
    let session: string | undefined;
    try {
      // The context hook first, so no other session's request ever shows `submit`.
      held.push(await deps.holdHooks());
      held.push(await holdTool());
      held.push(await deps.listen((event) => run.settle(endOf(event, session))));
      const created = await host.session.create({
        title: `OMH ${options.agent}`,
        agent: options.agent,
        location: { directory: host.location.directory },
        metadata: helperMetadata(options.parent.id),
        permissions: helperRules(options.permissions),
        ...(ready.model ? { model: ready.model } : {}),
      });
      session = created.id;
      deps.sessions.rememberHelper(session, options.parent.id);
      live.add(session, liveHelper(options, ready.input, run.settle));
      await host.session.prompt({ sessionID: session, text: options.prompt });
    } catch (error) {
      run.settle({ kind: "failed", reason: messageOf(error) });
    }
    try {
      return await run.settled;
    } finally {
      run.end();
      if (session !== undefined) await remove(session);
      for (const release of held.toReversed()) await release();
    }
  };

  return create;
}

/** What the host needs from the options before a session exists, or why it cannot have it. */
function prepare<T>(
  options: HelperOptions<T>
):
  | { kind: "ready"; model: ReturnType<typeof modelRef>; input: Record<string, unknown> }
  | { kind: "failed"; reason: string } {
  const model = options.model === undefined ? undefined : modelRef(options.model);
  if (options.model !== undefined && !model) {
    return { kind: "failed", reason: `the model "${options.model}" is not "provider/model"` };
  }
  try {
    const input = z.toJSONSchema(options.submit.schema) as Record<string, unknown>;
    return { kind: "ready", model, input };
  } catch (error) {
    return { kind: "failed", reason: `the submit schema has no JSON Schema: ${messageOf(error)}` };
  }
}

/** The first result wins: a submit, the run's end, the timeout or the signal. */
function settleOnce<T>(options: HelperOptions<T>) {
  let resolve = (_: HelperResult<T>) => {};
  const settled = new Promise<HelperResult<T>>((r) => {
    resolve = r;
  });
  const settle = (result: HelperResult<T> | undefined) => result && resolve(result);
  const onAbort = () => settle({ kind: "aborted" });
  const ms = Math.min(options.timeoutMs, MAX_TIMER_MS);
  const timer = setTimeout(() => settle({ kind: "timedOut" }), ms);
  options.signal.addEventListener("abort", onAbort, { once: true });
  const end = () => {
    clearTimeout(timer);
    options.signal.removeEventListener("abort", onAbort);
  };
  return { settle, settled, end };
}

function liveHelper<T>(
  options: HelperOptions<T>,
  input: Record<string, unknown>,
  settle: (result: HelperResult<T>) => void
): Live {
  let refused = 0;
  return {
    submit: { description: options.submit.description, input },
    take: (payload) => {
      const parsed = options.submit.schema.safeParse(payload);
      if (parsed.success) {
        settle({ kind: "submitted", value: parsed.data });
        return { kind: "accepted" };
      }
      refused += 1;
      const spent = refused >= options.submit.maxInvalid;
      if (spent) settle({ kind: "failed", reason: `the schema refused ${refused} submits` });
      return { kind: "refused", issues: z.prettifyError(parsed.error), spent };
    },
  };
}

/** A run that ends before a submit settles the helper as failed, with the host's reason. */
function endOf(event: HostEvent, session: string | undefined): HelperResult<never> | undefined {
  if (session === undefined || event.data.sessionID !== session) return undefined;
  switch (event.type) {
    case "session.execution.succeeded":
      return { kind: "failed", reason: NO_SUBMIT };
    case "session.execution.failed":
      return { kind: "failed", reason: event.data.error.message };
    case "session.execution.interrupted":
      return { kind: "failed", reason: `the host interrupted it (${event.data.reason})` };
    default:
      return undefined;
  }
}

const NO_SUBMIT = "it stopped without a submit its schema accepts";
const NOT_A_HELPER = "OMH: submit is only for the helper sessions OMH starts.";
const ACCEPTED = "Submitted. Nothing else is needed.";

/** What the helper reads when its schema refuses a submit. */
export function submitRefusal(issues: string, spent: boolean): string {
  const next = spent ? "That was the last attempt." : "Fix it and call submit again.";
  return `OMH: the submit does not match its schema.\n${issues}\n${next}`;
}
