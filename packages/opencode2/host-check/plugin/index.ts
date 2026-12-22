// The plugin the host check loads into OpenCode: the adapter's real host, started by core's real
// `start`, with one probe module in place of OMH's features. The probe writes what each port call
// saw as a JSON line to `options.out`, and acts on the `check:<name>` marker in a session's prompt.
import { appendFileSync } from "node:fs";
import {
  AGENT,
  type AgentId,
  type HelperPermissions,
  PIN,
  type SessionRef,
  start,
  type ToolCall,
  type ToolChange,
  ToolRefusal,
} from "@omh/core";
import { READ_ONLY } from "@omh/core/testing";
import type { Plugin } from "@opencode/plugin";
import { z } from "zod";
import { createDebugLog } from "../../src/debug";
import { createOpenCodeHost } from "../../src/host";
import { type Fields, PROBE } from "../probe";

type Module = NonNullable<Parameters<typeof start>[2]>[number];
/** The port as a module sees it, scoped by core's `start`. */
type Host = Parameters<Module["register"]>[0]["host"];
type Write = (row: Fields) => void;

interface Helper {
  agent: AgentId;
  model?: string;
  prompt: string;
  permissions: HelperPermissions;
}
const SUBMITS: Helper = {
  agent: AGENT.critic,
  prompt: PROBE.helperPrompt,
  permissions: { edit: "deny", shell: "deny" },
};
/** The helper a check's session starts at its first stop, by the check's marker. */
const HELPERS = new Map<string | undefined, Helper>([
  ["helper", SUBMITS],
  ["helper-model", SUBMITS],
  ["helper-agent-model", { ...SUBMITS, agent: AGENT.explore }],
  ["helper-level", { ...SUBMITS, model: `probe/${PROBE.otherModel}#${PROBE.level}` }],
  ["helper-shell", { ...SUBMITS, prompt: PROBE.shellHelperPrompt, permissions: READ_ONLY }],
]);

const OptionsSchema = z.object({ out: z.string(), debug: z.string() });

export default {
  id: "omh-host-check",
  setup: async (context: Plugin.Context) => {
    const { out, debug } = OptionsSchema.parse(context.options);
    const write: Write = (row) =>
      appendFileSync(out, `${JSON.stringify({ ...row, t: Date.now() })}\n`);
    write({ event: "setup", version: context.app.version });
    // As the plugin's entry does: the server runs with the check's own `SHELL` and `AI_AGENT`.
    const { SHELL: shell, AI_AGENT: aiAgent } = process.env;
    const host = createOpenCodeHost(context, { log: createDebugLog(debug), shell, aiAgent });
    await addReadTool(context);
    const probe: Module = {
      name: "probe",
      register: async (ctx) => {
        await registerProbe(ctx.host, write, context.location.directory);
        write({ event: "ready" });
      },
    };
    return start(host, { directory: context.location.directory }, [probe]);
  },
} satisfies Plugin.Plugin;

/** A tool as another plugin of the user's may add it, which the host judges as a `read`. */
async function addReadTool({ tool }: Plugin.Context): Promise<void> {
  await tool.transform((editor) =>
    editor.add({
      name: PROBE.readTool,
      description: "Finds a symbol.",
      input: z.looseObject({}),
      options: { codemode: false, permission: "read" },
      execute: async () => ({ content: PROBE.readOutput }),
    })
  );
}

async function registerProbe(host: Host, write: Write, directory: string): Promise<void> {
  /** The check each session runs, from the marker in its first prompt. A helper runs its parent's. */
  const checks = new Map<string, string>();
  const checkOf = (session: SessionRef) => checks.get(session.parentID ?? session.id);
  const interrupted = new Set<string>();
  /** A parent woken by its helper's report would start another at each stop, without end. */
  const helped = new Set<string>();
  /** Sessions that got their one quiet notice. */
  const quieted = new Set<string>();

  await host.registerAgent({
    id: AGENT.conductor,
    mode: "primary",
    name: PROBE.conductorName,
    color: PROBE.conductorColor,
    prompt: PROBE.conductorPrompt,
    permissions: { shell: { allow: ["echo"] }, subagents: [AGENT.explore] },
  });
  await host.registerAgent({
    id: AGENT.critic,
    mode: "internal",
    prompt: "Answer through submit.",
  });
  // The rules `scouts.ts` gives a Scout.
  await host.transformAgent(AGENT.explore, (agent) => ({
    ...agent,
    name: PROBE.scoutName,
    permissions: READ_ONLY,
  }));
  await host.registerCommand({ name: "probe", description: "OMH host check" }, async (s, args) => {
    write({ event: "command", session: s.id, args });
    return `${PROBE.commandReply} ${args}`;
  });

  await host.onUserPrompt(async (prompt) => {
    const check = /check:([a-z-]+)/.exec(prompt.text)?.[1];
    if (check && !prompt.session.parentID) checks.set(prompt.session.id, check);
    write({ event: "prompt", session: prompt.session.id, prompt });
    if (check === "pin") await host.setPinned(prompt.session, PIN.card, PROBE.pin);
  });

  await host.onToolBefore(async (call, signal) => {
    write({ event: "toolBefore", session: call.session.id, call });
    if (call.kind === "schedule") throw new ToolRefusal(PROBE.scheduleRefusal);
    if (call.kind === "session") throw new ToolRefusal(PROBE.sessionRefusal);
    return call.kind === "shell" ? await probeShell(host, call, signal, write) : undefined;
  });

  await host.onToolAfter(async (call, result) => {
    write({ event: "toolAfter", session: call.session.id, call, result });
  });

  await host.onIdle(async (idle, signal) => {
    const lastReply = await host.lastReply(idle.session);
    write({ event: "idle", session: idle.session.id, idle, lastReply });
    const check = idle.session.parentID ? undefined : checkOf(idle.session);
    await probeNotice(host, check, idle.session, lastReply, quieted);
    if (check === "hold") {
      write({ event: "holding", session: idle.session.id });
      await abortedWithin(signal, 30_000);
      write({ event: "released", session: idle.session.id, aborted: signal.aborted });
    }
    if (check === "ask") await probeAsk(host, idle.session, signal, write);
    if (check === "exec-env") {
      const options = { cwd: directory, timeoutMs: 10_000, signal, session: idle.session };
      write({ event: "exec", session: idle.session.id, result: await host.exec("env", options) });
    }
    const helper = HELPERS.get(check);
    if (helper && !helped.has(idle.session.id)) {
      helped.add(idle.session.id);
      await probeHelper(host, idle.session, helper, signal, write);
    }
  });

  await host.onContext((request) => ({
    ...request,
    entries: request.entries.map((entry) =>
      entry.kind === "tool" && entry.output.includes(PROBE.secret)
        ? { ...entry, output: PROBE.masked }
        : entry
    ),
  }));

  await host.onCompaction(async (session) => {
    write({ event: "compaction", session: session.id });
    if (checkOf(session) === "pin")
      await host.setPinned(session, PIN.card, PROBE.pinAfterCompaction);
  });

  await host.onUsage(async (usage) => {
    write({ event: "usage", session: usage.session.id, usage });
    if (checkOf(usage.session) !== "interrupt" || interrupted.has(usage.session.id)) return;
    interrupted.add(usage.session.id);
    await host.interrupt(usage.session);
    write({ event: "interrupted", session: usage.session.id });
  });
}

/** The notice a check's session gets at a stop: one until the agent answers it, or one quiet one. */
async function probeNotice(
  host: Host,
  check: string | undefined,
  session: SessionRef,
  lastReply: string,
  quieted: Set<string>
): Promise<void> {
  if (check === "notice" && !lastReply.includes(PROBE.afterNotice)) {
    await host.postNotice(session, { label: "OMH host check", text: PROBE.notice });
  }
  if (check === "quiet-notice" && !quieted.has(session.id)) {
    quieted.add(session.id);
    const text = PROBE.quietNotice;
    await host.postNotice(session, { label: "OMH host check", text, quiet: true });
  }
}

type ShellCall = Extract<ToolCall, { kind: "shell" }>;

/** What each marker in a shell command asks of the hook before the command runs. */
async function probeShell(
  host: Host,
  { command, session }: ShellCall,
  signal: AbortSignal,
  write: Write
): Promise<ToolChange | undefined> {
  if (command.includes(PROBE.askMarker)) {
    const answer = await probeAsk(host, session, signal, write);
    if (answer.kind === "dismissed") throw new ToolRefusal(PROBE.refusal);
  }
  if (command.includes(PROBE.holdMarker)) {
    await host.postNotice(session, { label: "OMH host check", text: PROBE.heldNotice });
    await Bun.sleep(PROBE.holdMs);
  }
  if (command.includes(PROBE.refuseMarker)) throw new ToolRefusal(PROBE.refusal);
  if (command.includes(PROBE.reviewMarker)) {
    await probeHelper(host, session, SUBMITS, signal, write);
  }
  if (command.includes(PROBE.pipefailMarker)) return { timeoutMs: 20_000, pipefail: true };
  if (command.includes(PROBE.joinMarker)) {
    return { pipefail: true, command: command.replace(/(?:; |\n)(git.*)/s, " && { $1; }") };
  }
  return command.includes(PROBE.raiseMarker) ? { timeoutMs: 20_000 } : undefined;
}

async function probeAsk(host: Host, session: SessionRef, signal: AbortSignal, write: Write) {
  const options = [
    { id: "yes", label: "Yes" },
    { id: "no", label: "No" },
  ];
  const answer = host.ask(session, { text: PROBE.question, options }, { signal });
  // `ask` resolves on the answer, and the form opens some time before: poll the host, as a
  // feature would.
  let open = false;
  for (let i = 0; i < 100 && !open; i++) {
    open = await host.hasOpenQuestion(session);
    if (!open) await Bun.sleep(50);
  }
  write({ event: "asking", session: session.id, open });
  const answered = await answer;
  const openAfter = await host.hasOpenQuestion(session);
  write({ event: "answered", session: session.id, answer: answered, openAfter });
  return answered;
}

async function probeHelper(
  host: Host,
  parent: SessionRef,
  { prompt, ...helper }: Helper,
  signal: AbortSignal,
  write: Write
) {
  const result = await host.createHelper({
    parent,
    ...helper,
    prompt: `${prompt}: submit your verdict.`,
    submit: {
      description: "Submit the verdict.",
      schema: z.object({ verdict: z.enum(["ship", "fix"]) }),
      maxInvalid: 2,
    },
    timeoutMs: 30_000,
    signal,
  });
  write({ event: "helper", session: parent.id, result });
}

function abortedWithin(signal: AbortSignal, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", done, { once: true });
  });
}
