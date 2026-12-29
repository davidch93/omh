// What came of a session: the probe's rows, and the requests the stub model got.
import { atLeast } from "../src/version";
import type { Request } from "./model";
import type { Row } from "./probe";
import type { Env } from "./server";

export const rows = (env: Env, event: string, session: string, since: number) =>
  env.rows().filter((r) => r.event === event && r.session === session && r.t >= since);

export function only(
  env: Env,
  event: string,
  session: string,
  since: number,
  match: (r: Row) => boolean = () => true
): Row {
  const found = rows(env, event, session, since).filter(match);
  if (found.length !== 1) throw new Error(`expected one ${event} row, found ${found.length}`);
  return found[0] as Row;
}

/** The release that the OpenCode under check tells its plugins, by which OMH goes. */
export const releaseOf = (env: Pick<Env, "rows">): string =>
  String(env.rows().find((row) => row.event === "setup")?.version);

/** Whether the OpenCode under check is `release` or a later one. */
export const isFrom = ({ version }: Pick<Env, "version">, release: readonly number[]) =>
  atLeast(version.split(" ").at(-1) ?? "", release);

export const callOf = (row: Row) =>
  row.call as { id: string; kind: string } & Record<string, unknown>;

/** The requests carrying `marker` that offered tools, as a run's do: a title request offers none. */
export const withTools = (env: Env, marker: string) =>
  env.model.requests(marker).filter((r) => r.tools.length > 0);

export function firstWithTools(env: Env, marker: string): Request {
  const [found] = withTools(env, marker);
  if (!found) throw new Error(`no model request carried ${marker} with tools`);
  return found;
}

/** Every tool result the model was sent, as text. */
export function toolOutputs(requests: readonly Request[]): string[] {
  return requests.flatMap((r) =>
    r.messages
      .filter((m) => m.role === "tool")
      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
  );
}

export const outputOf = (result: unknown) => (result as { output: string }).output;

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
