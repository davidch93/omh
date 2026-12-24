// What the stub model says: the calls that the checks have an agent make.
import type { Reply } from "./model";

export function shell(command: string, args: Record<string, unknown> = {}) {
  return { tools: [{ name: "shell", args: { command, ...args } }] } satisfies Reply;
}

/** A call of OpenCode's `read`. */
export function readFile(path: string): Reply {
  return { tools: [{ name: "read", args: { path } }] };
}

/** A call of OpenCode's `question`, with one question. The user may also type an answer. */
export function asks(question: string): Reply {
  const options = [{ label: "Yes", description: "Keep it." }];
  return {
    tools: [{ name: "question", args: { questions: [{ question, header: "q", options }] } }],
  };
}

/** A Code Mode script. */
export function script(code: string): Reply {
  return { tools: [{ name: "execute", args: { code } }] };
}

/** A Code Mode call that creates an automation. */
export const AUTOMATION = `tools.automation.create({
  name: "probe", trigger: { type: "at", at: "in 1 hour" },
  action: { type: "shell", command: "echo probe" },
})`;

export const startArgs = (agent: string, text: string) => ({
  agent,
  description: "probe",
  prompt: text,
});

/** A call that starts `agent` as a subagent. */
export function start(agent: string, text: string): Reply {
  return { tools: [{ name: "subagent", args: startArgs(agent, text) }] };
}

/** Adds a file, so the work tree is one that no check has run on. */
export const adds = (name: string): Reply => ({
  tools: [{ name: "write", args: { path: `${name}.txt`, content: name } }],
});
