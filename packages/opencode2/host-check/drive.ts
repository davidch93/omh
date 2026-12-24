import { AGENT } from "@omh/core";
import type { Reply } from "./model";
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

/** The permission request that waits for the user in the session, once there is one. */
export async function openRequest(env: Env, session: string) {
  const open = () => env.client.permission.list({ sessionID: session });
  await until(async () => (await open()).length > 0, "no permission request opened");
  const [request] = await open();
  if (!request) throw new Error("the permission request closed by itself");
  return request;
}

/** What OMH's own features ask in the session, and the id of the form, once there is one. */
export async function openQuestion(
  env: Env,
  session: string
): Promise<{ id: string; asked: string }> {
  const open = () => env.client.session.form.list({ sessionID: session });
  await until(async () => (await open()).length > 0, "OMH asked nothing");
  const [form] = await open();
  if (!form) throw new Error("the question closed by itself");
  return { id: form.id, asked: form.fields[0].description ?? "" };
}

/** The text of each reply the agent gave in the session, oldest first, as the host holds them. */
export async function repliesIn(env: Env, session: string): Promise<string[]> {
  const messages = await env.client.session.context({ sessionID: session });
  return messages.flatMap((message) => {
    if (message.type !== "assistant") return [];
    return [
      message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
    ];
  });
}

/** Waits until the host reports no run for the session. */
export const inactive = (env: Env, session: string) =>
  until(
    async () => !(session in (await env.client.session.active())),
    "the session's run did not end"
  );

/** Asks the host until `met`, or throws `failure`. */
export async function until(met: () => Promise<boolean>, failure: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await met()) return;
    await Bun.sleep(100);
  }
  throw new Error(failure);
}
