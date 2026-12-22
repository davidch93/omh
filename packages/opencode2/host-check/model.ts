// A scripted model behind OpenAI's chat completions API, so OpenCode runs a session with no
// provider, no network and no tokens. Each request takes the first reply whose `when` occurs in it.
// A request that offers no tools, such as a session's title or a compaction's summary, takes none.

export type Reply = {
  /** Text the request must contain. Left out, the reply serves any request. */
  when?: string;
  text?: string;
  /** Tool calls, in one assistant message, with their arguments. */
  tools?: { name: string; args: Record<string, unknown> }[];
  /** How long the model takes to answer. */
  delayMs?: number;
};

/** One request as the host sent it: the tools it offered and the messages, oldest first. */
export interface Request {
  model: string;
  tools: string[];
  messages: { role: string; content?: unknown }[];
  /** The whole body as sent, for a plain substring search. */
  raw: string;
}

export interface Model {
  /** The base URL an `openai-compatible` provider takes. */
  url: string;
  /** Replaces the replies still queued, so a check never takes one an earlier check left. */
  script(...replies: Reply[]): void;
  /** Every request so far whose body contains `marker`. */
  requests(marker?: string): Request[];
  stop(): void;
}

/** What a request gets when no scripted reply matches it, so every run reaches a stop. */
const DEFAULT_TEXT = "probe: nothing scripted";

export function startModel(): Model {
  const queue: Reply[] = [];
  const seen: Request[] = [];
  let calls = 0;

  const take = (raw: string): Reply => {
    let at = queue.findIndex((reply) => reply.when !== undefined && raw.includes(reply.when));
    if (at === -1) at = queue.findIndex((reply) => reply.when === undefined);
    return at === -1 ? { text: DEFAULT_TEXT } : (queue.splice(at, 1)[0] as Reply);
  };

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      if (!new URL(request.url).pathname.endsWith("/chat/completions")) {
        return new Response("not found", { status: 404 });
      }
      const raw = await request.text();
      const body = JSON.parse(raw) as {
        model: string;
        tools?: { function: { name: string } }[];
        messages: Request["messages"];
      };
      const tools = (body.tools ?? []).map((tool) => tool.function.name).sort();
      seen.push({ model: body.model, tools, messages: body.messages, raw });
      calls += 1;
      const reply: Reply = tools.length > 0 ? take(raw) : { text: DEFAULT_TEXT };
      if (reply.delayMs !== undefined) await Bun.sleep(reply.delayMs);
      return new Response(stream(reply, calls), {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}/v1`,
    script: (...replies) => {
      queue.splice(0, queue.length, ...replies);
    },
    requests: (marker) => (marker ? seen.filter((r) => r.raw.includes(marker)) : [...seen]),
    stop: () => {
      server.stop(true);
    },
  };
}

function stream(reply: Reply, call: number): string {
  const chunk = (delta: unknown, finish: string | null) =>
    `data: ${JSON.stringify({
      id: `probe-${call}`,
      object: "chat.completion.chunk",
      created: 0,
      model: "probe",
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(finish ? { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } : {}),
    })}\n\n`;
  const calls = (reply.tools ?? []).map((tool, index) => ({
    index,
    id: `call_${call}_${index}`,
    type: "function",
    function: { name: tool.name, arguments: JSON.stringify(tool.args) },
  }));
  const parts = calls.length
    ? [chunk({ role: "assistant", tool_calls: calls }, null), chunk({}, "tool_calls")]
    : [chunk({ role: "assistant", content: reply.text ?? "" }, null), chunk({}, "stop")];
  return `${parts.join("")}data: [DONE]\n\n`;
}
