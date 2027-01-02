// `HostPort` on OpenCode, wired from one piece per concern. Every registration holds its host
// hooks only while it lives, so the plugin's stop leaves nothing behind and a reload starts with
// exactly one of each.
import type { HostPort, Release } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import { createAgents } from "./agents";
import type { Log } from "./debug";
import { createExec } from "./exec";
import { createContextHook } from "./hooks/context";
import { createIdleHook } from "./hooks/idle";
import { createPromptHook } from "./hooks/prompt";
import { createRunEndHook } from "./hooks/run-end";
import { createToolHooks, hasPipefail } from "./hooks/tools";
import { createUsageHook } from "./hooks/usage";
import { createExitCheck } from "./permissions/outside";
import { createUnseenCheck } from "./permissions/unseen";
import { both } from "./registrations";
import { createValidator } from "./safety";
import { createArrivals } from "./sessions/arrivals";
import { createAsk } from "./sessions/ask";
import { createCriticSpending } from "./sessions/critic-spent";
import { createEvents } from "./sessions/events";
import { createHelpers, type LiveHelpers } from "./sessions/helpers";
import { createNotices, type Wait } from "./sessions/notices";
import { createQueries } from "./sessions/queries";
import { createSessions } from "./sessions/sessions";
import { createShellEnvs } from "./shell-env";
import { createCommands } from "./slash-commands";

export interface HostOptions {
  log: Log;
  /**
   * The user's login shell, as `SHELL` names it: the host's shell tool runs it (#5). Left out, no
   * call runs with `pipefail`.
   */
  shell?: string | undefined;
  /** The server's `AI_AGENT`, which its shell tool passes on (`shell-env.ts`). */
  aiAgent?: string | undefined;
  /** The user's home folder, where a `~` in a helper's shell line leads. */
  home: string;
  /** Waits, for a quiet notice or a prompt that may never arrive: a timer, unless a test says otherwise. */
  wait?: Wait;
}

export function createOpenCodeHost(
  ctx: Plugin.Context,
  { log, shell, aiAgent, home, wait }: HostOptions
): HostPort {
  const listen = createEvents(ctx, log);
  const sessions = createSessions(ctx);
  const spending = createCriticSpending(ctx);
  const live: LiveHelpers = new Map();
  const agents = createAgents(ctx, (session) => live.get(session), log);
  const deps = { sessions, listen, validate: createValidator(log), log };
  const arrivals = createArrivals(listen, wait);
  const prompts = createPromptHook(ctx, { ...deps, arrivals });
  const { directory, project } = ctx.location;
  const shellEnvs = createShellEnvs(ctx, { ...deps, version: ctx.app.version, aiAgent });
  const tools = createToolHooks(ctx, {
    ...deps,
    refuseUnseen: createUnseenCheck({
      rulesOn: agents.rulesOn,
      allowlisted: agents.allowlisted,
      refuseExit: createExitCheck(ctx.permission, { directory, root: project.directory, home }),
      log,
    }),
    pipefail: hasPipefail(shell),
    shellLines: shellEnvs,
  });
  const idle = createIdleHook(ctx, { ...deps, arrivals });
  const notices = createNotices(ctx, listen, wait);
  const holdContext = createContextHook(ctx, {
    log,
    submitFor: (session) => live.get(session)?.submit,
  });
  const runEnd = createRunEndHook(deps);
  const usage = createUsageHook({ ...deps, spending });
  const queries = createQueries(ctx, sessions, log);
  /** An agent OMH names holds `execute.before` too, for what no permission sees (#8). */
  const withToolBefore = (register: () => Promise<Release>) => both(tools.holdBefore, register);

  return {
    onUserPrompt: prompts.onUserPrompt,
    onToolBefore: tools.onToolBefore,
    onToolAfter: tools.onToolAfter,
    onIdle: (fn) => both(notices.hold, () => idle.onIdle(fn)),
    onRunEnd: runEnd.onRunEnd,
    onUsage: usage.onUsage,
    registerAgent: (agent) => withToolBefore(() => agents.register(agent)),
    transformAgent: (id, fn) => withToolBefore(() => agents.transform(id, fn)),
    registerCommand: createCommands(ctx, log).registerCommand,
    postNotice: notices.postNotice,
    ask: createAsk(ctx.session.form, listen),
    createHelper: createHelpers(ctx, {
      live,
      sessions,
      spending,
      listen,
      // `context` for its `submit`, `execute.before` for its rules (#8), and the user's rules (#134).
      holdHooks: () => both(() => both(agents.holdRules, tools.holdBefore), holdContext),
      log,
    }),
    exec: createExec(ctx.permission, shellEnvs, log),
    hasOpenQuestion: queries.hasOpenQuestion,
    activeGoal: queries.activeGoal,
    topAgent: queries.topAgent,
  };
}
