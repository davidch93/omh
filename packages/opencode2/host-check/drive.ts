// Runs a session, and waits for what comes of it.
import { AGENT, type UsageUpdate } from "@omh/core";
import type { Reply } from "./model";
import type { Row } from "./probe";
import { withTools } from "./seen";
import type { Env } from "./server";

/**
 * A new session running `agent`, prompted with its check's marker, and when the prompt was sent.
 * A reply serves only a request that carries the marker, unless it names its own `when`, so a
 * session an earlier check left running cannot take it and fail the wrong check.
 */
export async function prompt(
  env: Env,
  marker: string,
  replies: Reply[],
  agent?: string,
  directory?: string
) {
  env.model.script(...replies.map((reply) => ({ when: marker, ...reply })));
  const session = await env.session(agent, directory);
  const since = Date.now();
  await env.client.session.prompt({ sessionID: session, text: marker });
  return { session, since };
}

export const stopOf = (env: Env, session: string, since: number) =>
  env.waitFor((r) => r.event === "idle" && r.session === session, since);

/** As `prompt`, for the Conductor in a project of its own. */
export const promptConductor = (env: Env, marker: string, directory: string, ...replies: Reply[]) =>
  prompt(env, marker, replies, AGENT.conductor, directory);

/** Waits until the agent reads `text`, as in one of OMH's notices. */
export const untilRead = (env: Env, marker: string, text: string) =>
  until(
    async () => withTools(env, marker).some((request) => request.raw.includes(text)),
    `the agent never read "${text}"`
  );

/** Waits until the session's inbox holds `text`, as a quiet notice does until the next prompt. */
export const untilInInbox = (env: Env, session: string, text: string) =>
  until(
    async () =>
      JSON.stringify(await env.client.session.inbox.list({ sessionID: session })).includes(text),
    `"${text}" never reached the session's inbox`
  );

/** The permission request that waits for the user in the session, once there is one. */
export const openRequest = (env: Env, session: string) =>
  found(
    async () => (await env.client.permission.list({ sessionID: session }))[0],
    "no permission request opened"
  );

/** The form that waits for the user in the session, once there is one. */
export const openForm = (env: Env, session: string) =>
  found(
    async () => (await env.client.session.form.list({ sessionID: session }))[0],
    "no question opened a form"
  );

/**
 * The report of the session's latest request, which can follow the stop. The stub counts 10 prompt
 * tokens for each request it gets with `marker`.
 */
export function lastReport(env: Env, marker: string, session: string, since: number): Promise<Row> {
  const input = 10 * env.model.requests(marker).length;
  const reported = (r: Row) => (r.usage as UsageUpdate).input === input;
  return env.waitFor((r) => r.event === "usage" && r.session === session && reported(r), since);
}

/** Waits until the host reports no run for the session. */
export const inactive = (env: Env, session: string) =>
  until(
    async () => !(session in (await env.client.session.active())),
    "the session's run did not end"
  );

/** Asks the host until `met`, or throws `failure`. */
export async function until(met: () => Promise<boolean>, failure: string): Promise<void> {
  await found(async () => (await met()) || undefined, failure);
}

/** Asks the host until `get` gives something, or throws `failure`. */
export async function found<T>(get: () => Promise<T | undefined>, failure: string): Promise<T> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const got = await get();
    if (got !== undefined) return got;
    await Bun.sleep(100);
  }
  throw new Error(failure);
}
