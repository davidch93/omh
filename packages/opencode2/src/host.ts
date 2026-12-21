// `HostPort` on OpenCode, wired from one piece per concern. Every registration holds its host
// hooks only while it lives, so the plugin's stop leaves nothing behind and a reload starts with
// exactly one of each.
import { type HostPort, type Release, run } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import { createAgents } from "./agents";
import { createAsk } from "./ask";
import { createCommands } from "./commands";
import type { Log } from "./debug";
import { createEvents } from "./events";
import { putEntry, removeEntry } from "./experimental";
import { createHelpers, type LiveHelpers } from "./helpers";
import { createContextHooks } from "./hooks/context";
import { createIdleHook } from "./hooks/idle";
import { createPromptHook } from "./hooks/prompt";
import { createToolHooks, hasPipefail } from "./hooks/tools";
import { createUsageHook } from "./hooks/usage";
import { createNotices, type Wait } from "./notices";
import { createQueries } from "./queries";
import { createValidator } from "./safety";
import { createSessions } from "./sessions";
import { both } from "./shared";
import { createShellEnvs } from "./shell-env";

export interface HostOptions {
  log: Log;
  /**
   * The user's login shell, as `SHELL` names it: the host's shell tool runs it (#5). Left out, no
   * call runs with `pipefail`.
   */
  shell?: string | undefined;
  /** The server's `AI_AGENT`, which its shell tool passes on (`shell-env.ts`). */
  aiAgent?: string | undefined;
  /** Waits out a quiet notice's delay: a timer, unless a test says otherwise. */
  wait?: Wait;
}

export function createOpenCodeHost(
  ctx: Plugin.Context,
  { log, shell, aiAgent, wait }: HostOptions
): HostPort {
  const listen = createEvents(ctx, log);
  const sessions = createSessions(ctx);
  const live: LiveHelpers = new Map();
  const agents = createAgents(ctx, (session) => live.get(session)?.rules, log);
  const deps = { sessions, listen, validate: createValidator(log), log };
  const prompts = createPromptHook(ctx, deps);
  const shellEnvs = createShellEnvs(ctx, { ...deps, version: ctx.app.version, aiAgent });
  const tools = createToolHooks(ctx, {
    ...deps,
    rulesOn: agents.rulesOn,
    allowlisted: agents.allowlisted,
    pipefail: hasPipefail(shell),
    shellLines: shellEnvs,
  });
  const idle = createIdleHook(ctx, deps);
  const notices = createNotices(ctx, listen, wait);
  const context = createContextHooks(ctx, {
    ...deps,
    submitFor: (session) => live.get(session)?.submit,
  });
  const usage = createUsageHook(deps);
  const queries = createQueries(ctx, log);
  /** An agent OMH names holds `execute.before` too, for what no permission sees (#8). */
  const withToolBefore = (register: () => Promise<Release>) => both(tools.holdBefore, register);

  return {
    onUserPrompt: prompts.onUserPrompt,
    onToolBefore: tools.onToolBefore,
    onToolAfter: tools.onToolAfter,
    onIdle: (fn) => both(notices.hold, () => idle.onIdle(fn)),
    onContext: context.onContext,
    onCompaction: context.onCompaction,
    onUsage: usage.onUsage,
    registerCommand: createCommands(ctx, sessions, log),
    registerAgent: (agent) => withToolBefore(() => agents.register(agent)),
    transformAgent: (id, fn) => withToolBefore(() => agents.transform(id, fn)),
    postNotice: notices.postNotice,
    setPinned: (session, key, text) => putEntry(ctx.session, session.id, key, text),
    clearPinned: (session, key) => removeEntry(ctx.session, session.id, key),
    ask: createAsk(ctx.session.form, listen),
    interrupt: async (session) => {
      await ctx.session.interrupt({ sessionID: session.id });
    },
    createHelper: createHelpers(ctx, {
      live,
      sessions,
      listen,
      // A live helper needs `context` for its `submit`, and `execute.before` for its rules (#8).
      holdHooks: () => both(tools.holdBefore, context.holdContext),
      log,
    }),
    exec: async (command, { cwd, timeoutMs, signal, session }) => {
      const { env, inherit } = shellEnvs.of(session.id);
      // Which environment the run stood in, for the field to count (#108). Never its values.
      log("exec", { session: session.id, environment: inherit ? "server" : "session" });
      // One stream, in the order the command wrote it: `run` keeps stdout and stderr apart. The
      // shell by its path, since the session's `PATH` need not name its folder.
      const argv = ["/bin/sh", "-c", `exec 2>&1\n${command}`];
      const result = await run(argv, { cwd, timeoutMs, signal, env, inherit });
      const output = result.stdout + result.stderr;
      return { exitCode: result.exitCode, output, ms: result.ms, timedOut: result.timedOut };
    },
    hasOpenQuestion: queries.hasOpenQuestion,
    activeGoal: queries.activeGoal,
    lastReply: queries.lastReply,
  };
}
