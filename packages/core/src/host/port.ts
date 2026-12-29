// `HostPort`: every call OMH makes to its host, in OMH's words (rule 1).
import type {
  AgentDef,
  AgentId,
  Answer,
  CommandDef,
  ExecOptions,
  ExecOutcome,
  Goal,
  HelperOptions,
  HelperResult,
  Idle,
  Notice,
  Question,
  Release,
  SessionRef,
  ToolCall,
  ToolChange,
  ToolResult,
  UsageUpdate,
  UserPrompt,
} from "./types";

/**
 * Every host call OMH makes. Each method wraps the OpenCode 2 primitive below. An issue number
 * names the issue that measured or added the row, and `docs/reference/host-facts.md` has the facts.
 *
 * | Method            | OpenCode 2 primitive                                                      |
 * | ----------------- | ------------------------------------------------------------------------- |
 * | `onUserPrompt`    | the `prompt` hook, plus the session's agent, read at that moment (#6)     |
 * | `onToolBefore`    | tool `execute.before`, awaited: a throw refuses, an input edit runs (#5), |
 * |                   | and `permission.evaluate` for a script's request to the host's own API    |
 * | `onToolAfter`     | tool `execute.after`: a shell result carries its exit code and time (#5)  |
 * | `onIdle`          | `experimental.idle`, awaited without a timeout, + the agent (#6, #8)      |
 * | `onRunEnd`        | `session.execution.succeeded`, `.failed` and `.interrupted` (#163)        |
 * | `onUsage`         | `session.usage.updated`: the session's totals after each request (#7)     |
 * | `registerAgent`   | `agent.transform`: an `internal` agent is a hidden primary one (#8), and  |
 * |                   | the user's `default_agent` wins over a `default` one (#126)               |
 * | `transformAgent`  | `agent.transform`: `name` shows only on a subagent's report line (#8)     |
 * | `registerCommand` | `command.transform`: its `execute` calls `session.switchAgent`, then      |
 * |                   | `session.prompt` (#170)                                                   |
 * | `postNotice`      | `session.synthetic`: the user sees only its `description`, at once (#6),  |
 * |                   | or once the run has ended if it is `quiet` (#60)                          |
 * | `ask`             | `session.form.create`, then the event that answers or closes it (#6)      |
 * | `createHelper`    | `session.create` without `parentID`, + a `submit` tool, then removal (#8) |
 * | `exec`            | `permission.assert` as the shell tool asks it, then `run` in `proc.ts`    |
 * | `hasOpenQuestion` | `session.form.list`: the `question` tool is built on forms (#6)           |
 * | `activeGoal`      | the goal plugin's `get` RPC: OMH reads `/goal` and never sets it (#6)     |
 * | `topAgent`        | `session.get`, from parent to parent, then the top one's agent (#152)     |
 *
 * Every handler returns a promise, so the adapter can catch a rejection. The rules of an agent OMH
 * registers or transforms hold over the project's and the session's through the host's
 * `permission.evaluate` hook, and those of a `createHelper` session through its own rules (#8). What
 * the user's rules deny, they deny a helper too (#134).
 */
export interface HostPort {
  onUserPrompt(fn: (prompt: UserPrompt) => Promise<void>): Promise<Release>;
  /**
   * The call waits for `fn`, which may `ask` before it refuses by throwing `ToolRefusal`. `signal`
   * aborts if the host drops the call meanwhile, as when the user interrupts the session. A shell
   * call that runs gets the longest `timeoutMs` any handler returned, when that is longer than its
   * own, and `pipefail` when any handler asked and the host's shell has it, with the `command` one
   * returned. Two that return different ones are a bug: the call then runs as typed, without
   * `pipefail`. A call the agent sent to the background stays there, unchanged.
   *
   * A script's request to the host's own API comes here too where it changes a session, an automation
   * or a project, as the `session` or `schedule` call it amounts to. It has no result to report.
   */
  onToolBefore(
    fn: (call: ToolCall, signal: AbortSignal) => Promise<ToolChange | undefined>
  ): Promise<Release>;
  /**
   * Not for a call that `onToolBefore` refused, whose permission the user rejected, or whose question
   * they dismissed.
   */
  onToolAfter(fn: (call: ToolCall, result: ToolResult) => Promise<void>): Promise<Release>;
  /**
   * Fires at each stop: a step of a session's run that ends on the agent's reply, including one
   * that asks a question or leaves a job running, and in helper sessions too. Not after an
   * interrupt or a failure. The run stays open until `fn` settles, however long, and a notice
   * posted meanwhile continues it to another stop, with each prompt that reached `onUserPrompt` by
   * then. `signal` aborts if the user interrupts meanwhile: then drop the stop's work and post
   * nothing, since a notice would start a run the user stopped. One run's stops reach `fn` one at a
   * time, but the run after an interrupt can stop while the interrupted run's `fn` still runs.
   */
  onIdle(fn: (idle: Idle, signal: AbortSignal) => Promise<void>): Promise<Release>;
  /**
   * The end of a session's run, however it ended: after its last stop, or with none, as when it fails or
   * the user interrupts it or rejects a call's permission. No call it made goes on, though a shell in the
   * background does. `session` is the id of any session of the host's, one in another folder included.
   */
  onRunEnd(fn: (session: string) => Promise<void>): Promise<Release>;
  /**
   * A report follows each model request, a title's and a compaction's included, but not one that
   * was interrupted.
   */
  onUsage(fn: (usage: UsageUpdate) => Promise<void>): Promise<Release>;
  registerAgent(agent: AgentDef): Promise<Release>;
  transformAgent(id: AgentId, fn: (agent: AgentDef) => AgentDef): Promise<Release>;
  /**
   * Sent, the command switches the session to its agent and prompts it, so `onUserPrompt` gets its text
   * like any other prompt. Sent while the agent works, it joins that run. A command that fails tells the
   * user why, since they sent it and would wait for nothing.
   */
  registerCommand(command: CommandDef): Promise<Release>;

  /**
   * The label shows at once, even while an `onIdle` handler still waits. Posted while that handler
   * runs, the notice continues the run once the handler settles, behind input already queued, such
   * as a prompt the user typed; if the user interrupts first, it waits for their next prompt. Posted
   * once the handler has returned, or after the interrupt, it starts a new run. Posted from an
   * `onToolBefore` handler, the agent reads it with the call's result, in the same request.
   *
   * A `quiet` notice, posted while an `onIdle` handler runs, costs no model request: the host gets
   * it once the run has ended, so its label shows then, and the agent reads its text with the
   * user's next prompt. Resolves before that. The session's next notice replaces one still waiting,
   * which would show an older result under a newer one.
   *
   * Post one from an `onUserPrompt` handler with `withPrompt`: its label shows above the prompt, and the
   * agent reads the two in one request. Without it, the notice starts a run that doesn't wait for the
   * prompt, and the agent can answer the notice alone. With it, that still happens to a prompt that the
   * user queues behind a run.
   */
  postNotice(session: SessionRef, notice: Notice): Promise<void>;
  ask(session: SessionRef, question: Question, options: { signal: AbortSignal }): Promise<Answer>;
  createHelper<T>(options: HelperOptions<T>): Promise<HelperResult<T>>;
  /**
   * OMH's own run of a shell command line, such as the check when no receipt matches the tree. It
   * gets the environment the host's shell tool gives the session's commands, so the line exits and
   * prints as it does in the agent's run. It needs the permission the Conductor needs for the same
   * line, so it may wait for the user first, however long: `timeoutMs` counts from the start of the
   * command.
   */
  exec(command: string, options: ExecOptions): Promise<ExecOutcome>;
  /** Counts the agent's questions and forms too, not only OMH's. Asked of the host, never cached. */
  hasOpenQuestion(session: SessionRef): Promise<boolean>;
  activeGoal(session: SessionRef): Promise<Goal | undefined>;
  /**
   * The agent that runs, at this moment, the session at the top of `session`'s chain of parents,
   * however deep a subagent is. `undefined` when the host can't tell.
   */
  topAgent(session: SessionRef): Promise<string | undefined>;
}

/** Refuses a tool call from `onToolBefore`. The agent sees the message verbatim. */
export class ToolRefusal extends Error {
  override readonly name = "ToolRefusal";
}
