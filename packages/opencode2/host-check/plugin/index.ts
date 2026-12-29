// The plugin the host check loads into OpenCode: the adapter's real host, started by core's real
// `start`, with one probe module in place of OMH's features. The probe writes what each port call
// saw as a JSON line to `options.out`, and acts on the `check:<name>` marker in a session's prompt.
// In a project with `options.features`, OMH's own features run instead, on those options.
import { appendFileSync } from "node:fs";
import { homedir } from "node:os";
import {
  AGENT,
  type AgentId,
  type HelperPermissions,
  type SessionRef,
  start,
  type ToolCall,
  type ToolChange,
  ToolRefusal,
} from "@omh/core";
import { CRITIC_PERMISSIONS, READ_ONLY } from "@omh/core/testing";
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
  ["helper-critic", { ...SUBMITS, prompt: PROBE.criticPrompt, permissions: CRITIC_PERMISSIONS }],
]);

const OptionsSchema = z.object({
  out: z.string(),
  debug: z.string(),
  features: z.looseObject({}).optional(),
  untested: z.string().optional(),
});

export default {
  id: "omh-host-check",
  setup: async (context: Plugin.Context) => {
    const { out, debug, features, untested } = OptionsSchema.parse(context.options);
    const { directory } = context.location;
    const write: Write = (row) =>
      appendFileSync(out, `${JSON.stringify({ ...row, instance: directory, t: Date.now() })}\n`);
    write({ event: "setup", version: context.app.version });
    // As the plugin's entry does: the server runs with the check's own `SHELL` and `AI_AGENT`.
    const { SHELL: shell, AI_AGENT: aiAgent } = process.env;
    const log = createDebugLog(debug);
    const host = createOpenCodeHost(context, { log, shell, aiAgent, home: homedir() });
    if (features) {
      await writeEvaluations(context, write);
      const stop = await start(host, { directory, options: features, untested });
      // The host runs the hooks in the order they came, so this one follows OMH's.
      await context.session.hook("prompt", async ({ prompt }) => {
        if (prompt.text.includes(PROBE.slowMarker)) await Bun.sleep(PROBE.slowMs);
      });
      return stop;
    }
    await addReadTool(context);
    const probe: Module = {
      name: "probe",
      register: async (ctx) => {
        await registerProbe(ctx.host, write, directory);
        write({ event: "ready" });
      },
    };
    return start(host, { directory }, [probe]);
  },
} satisfies Plugin.Plugin;

/** Writes what the host asks its permission rules, for an agent's call and for OMH's. */
async function writeEvaluations({ permission }: Plugin.Context, write: Write): Promise<void> {
  await permission.hook("evaluate", ({ sessionID, agent, action, resources }) =>
    write({ event: "evaluate", session: sessionID, asked: { agent, action, resources } })
  );
}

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
  /** The check each session runs, from its latest prompt with a marker. A helper runs its parent's. */
  const checks = new Map<string, string>();
  const checkOf = (session: SessionRef) => checks.get(session.parentID ?? session.id);
  /** A parent woken by its helper's report would start another at each stop, without end. */
  const helped = new Set<string>();
  /** Sessions that got their one notice: the stop after it is the agent's answer. */
  const noticed = new Set<string>();

  await host.registerAgent({
    id: AGENT.conductor,
    mode: "primary",
    name: PROBE.conductorName,
    color: PROBE.conductorColor,
    prompt: PROBE.conductorPrompt,
    // `env` for `exec`, which the host judges as the Conductor's own call.
    permissions: { shell: { allow: ["echo", "env"] }, subagents: { deny: [AGENT.general] } },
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

  await host.registerCommand({
    name: PROBE.failingCommand,
    description: "Fails.",
    agent: AGENT.conductor,
    text: () => {
      throw new Error(PROBE.commandFailure);
    },
  });

  await host.onUserPrompt(async (prompt) => {
    const check = /check:([a-z-]+)/.exec(prompt.text)?.[1];
    if (check && !prompt.session.parentID) checks.set(prompt.session.id, check);
    write({ event: "prompt", session: prompt.session.id, prompt });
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
    write({ event: "idle", session: idle.session.id, idle });
    const check = idle.session.parentID ? undefined : checkOf(idle.session);
    await probeNotice(host, check, idle.session, noticed);
    if (check === "hold") {
      write({ event: "holding", session: idle.session.id });
      await abortedWithin(signal, 30_000);
      write({ event: "released", session: idle.session.id, aborted: signal.aborted });
    }
    if (check === "ask") await probeAsk(host, idle.session, signal, write);
    if (check === "exec-env") {
      const options = { cwd: directory, timeoutMs: 10_000, signal, session: idle.session };
      const result = await host.exec("env", options);
      write({ event: "exec", session: idle.session.id, result });
    }
    const helper = HELPERS.get(check);
    if (helper && !helped.has(idle.session.id)) {
      helped.add(idle.session.id);
      await probeHelper(host, idle.session, helper, signal, write);
    }
  });

  await host.onRunEnd(async (session) => write({ event: "runEnd", session }));

  await host.onUsage(async (usage) => {
    write({ event: "usage", session: usage.session.id, usage });
  });
}

/** The one notice a check's session gets, at its first stop. */
async function probeNotice(
  host: Host,
  check: string | undefined,
  session: SessionRef,
  noticed: Set<string>
): Promise<void> {
  if ((check !== "notice" && check !== "quiet-notice") || noticed.has(session.id)) return;
  noticed.add(session.id);
  const label = "OMH host check";
  if (check === "notice") await host.postNotice(session, { label, text: PROBE.notice });
  else await host.postNotice(session, { label, text: PROBE.quietNotice, quiet: true });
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
  const question = { title: PROBE.questionTitle, text: PROBE.question, options };
  const answer = host.ask(session, question, { signal });
  let settled = false;
  const settle = () => {
    settled = true;
  };
  void answer.then(settle, settle);
  // `ask` resolves on the answer, and the form opens some time before: poll the host, as a
  // feature would. `opencode run` can close the form before a poll sees it.
  let open = false;
  for (let i = 0; i < 100 && !open && !settled; i++) {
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
