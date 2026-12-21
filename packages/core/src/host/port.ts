import type {
  AgentDef,
  AgentId,
  Answer,
  Command,
  ExecOptions,
  ExecResult,
  Goal,
  HelperOptions,
  HelperResult,
  Idle,
  ModelRequest,
  Notice,
  PinKey,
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
 * names the spike that measured the row, or the issue that still has to confirm it.
 *
 * | Method            | OpenCode 2 primitive                                                      |
 * | ----------------- | ------------------------------------------------------------------------- |
 * | `onUserPrompt`    | the `prompt` hook, plus the session's agent, read at that moment (#6)     |
 * | `onToolBefore`    | tool `execute.before`, awaited: a throw refuses, an input edit runs (#5)  |
 * | `onToolAfter`     | tool `execute.after`: a shell result carries its exit code and time (#5)  |
 * | `onIdle`          | `experimental.idle`, awaited without a timeout, + the agent (#6, #8)      |
 * | `onContext`       | the `context` hook: a change reaches that request only (#7)               |
 * | `onCompaction`    | the `compaction` hook, before each attempt at the summary (#7)            |
 * | `onUsage`         | `session.usage.updated`: the session's totals after each request (#7)     |
 * | `registerCommand` | `command.transform`: the reply is the command's error, as `/goal`'s (#9)  |
 * | `registerAgent`   | `agent.transform`: an `internal` agent is a hidden primary one (#8)       |
 * | `transformAgent`  | `agent.transform`: `name` shows only on a subagent's report line (#8)     |
 * | `postNotice`      | `session.synthetic`: the user sees only its `description`, at once (#6),  |
 * |                   | or once the run has ended if it is `quiet` (#60)                          |
 * | `setPinned`       | `instructions.entry.put`: kept across compaction, revert and fork (#7)    |
 * | `clearPinned`     | `instructions.entry.remove` (#7)                                          |
 * | `ask`             | the `question` tool, built on forms, or `session.form` in plugin context  |
 * | `interrupt`       | `session.interrupt`, which takes no reason (#7)                           |
 * | `createHelper`    | `session.create` without `parentID`, + a `submit` tool, then removal (#8) |
 * | `exec`            | none: the adapter runs the command through `run` in `proc.ts`             |
 * | `hasOpenQuestion` | `session.form.list`: the `question` tool is built on forms (#6)           |
 * | `activeGoal`      | the goal plugin's `get` RPC: OMH reads `/goal` and never sets it (#6)     |
 * | `lastReply`       | the agent's last message in `session.context`, read when asked (#8)       |
 *
 * Every handler but `onContext`'s returns a promise, so the adapter can catch a rejection. The
 * rules of an agent OMH registers or transforms hold over the project's and the session's through the
 * host's `permission.evaluate` hook, and those of a `createHelper` session through its own rules (#8).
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
   */
  onToolBefore(
    fn: (call: ToolCall, signal: AbortSignal) => Promise<ToolChange | undefined>
  ): Promise<Release>;
  /** Not for a call that `onToolBefore` refused, or whose permission the user rejected. */
  onToolAfter(fn: (call: ToolCall, result: ToolResult) => Promise<void>): Promise<Release>;
  /**
   * Fires at each stop: a step of a session's run that ends on the agent's reply, including one
   * that asks a question or leaves a job running, and in helper sessions too. Not after an
   * interrupt or a failure. The run stays open until `fn` settles, however long, and a notice
   * posted meanwhile continues it to another stop. `signal` aborts if the user interrupts
   * meanwhile: then drop the stop's work and post nothing, since a notice would start a run the
   * user stopped. One run's stops reach `fn` one at a time, but the run after an interrupt can stop
   * while the interrupted run's `fn` still runs.
   */
  onIdle(fn: (idle: Idle, signal: AbortSignal) => Promise<void>): Promise<Release>;
  /**
   * Runs on every model request, the mid-run ones that end on a tool output included. The host
   * keeps its history as it was, so `fn` reapplies its change each time, and the same history must
   * give the same result: a change to an earlier entry breaks the prompt cache from there, and the
   * reasoning after it.
   */
  onContext(fn: (request: ModelRequest) => ModelRequest): Promise<Release>;
  /**
   * Runs before the host asks for the summary, once per attempt, and the summary runs either way.
   * An entry pinned here reaches the agent right after the summary. If the agent had read an older
   * text under that key, the compaction keeps that text in the system prompt, and the new one
   * supersedes it.
   */
  onCompaction(fn: (session: SessionRef) => Promise<void>): Promise<Release>;
  /**
   * A report follows each model request, a title's and a compaction's included, but not one that
   * was interrupted.
   */
  onUsage(fn: (usage: UsageUpdate) => Promise<void>): Promise<Release>;
  /** `fn` resolves to the reply the user sees, which reaches no agent and starts no turn. */
  registerCommand(
    command: Command,
    fn: (session: SessionRef, args: string) => Promise<string>
  ): Promise<Release>;
  registerAgent(agent: AgentDef): Promise<Release>;
  transformAgent(id: AgentId, fn: (agent: AgentDef) => AgentDef): Promise<Release>;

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
   */
  postNotice(session: SessionRef, notice: Notice): Promise<void>;
  /**
   * Replaces the entry already under `key`, if any. The agent reads the change at its next step,
   * after its history, which keeps the old text until a compaction; the compaction moves the text
   * the agent read last into the system prompt. The same text again does nothing.
   */
  setPinned(session: SessionRef, key: PinKey, text: string): Promise<void>;
  /**
   * Removes the entry under `key`, so a finished quest's plan or card stops applying. The agent
   * reads that at its next step, and a compaction after that drops the old text.
   */
  clearPinned(session: SessionRef, key: PinKey): Promise<void>;
  ask(session: SessionRef, question: Question, options: { signal: AbortSignal }): Promise<Answer>;
  /**
   * Stops the session's run, if one is running: the request in flight ends with no usage report, a
   * running tool is killed, and no `onIdle` stop follows. The session takes the user's next prompt.
   */
  interrupt(session: SessionRef): Promise<void>;
  createHelper<T>(options: HelperOptions<T>): Promise<HelperResult<T>>;
  /**
   * OMH's own run of a shell command line, such as the check when no receipt matches the tree. It
   * gets the environment the host's shell tool gives the session's commands, so the line exits and
   * prints as it does in the agent's run.
   */
  exec(command: string, options: ExecOptions): Promise<ExecResult>;
  /** Counts the agent's questions and forms too, not only OMH's. Asked of the host, never cached. */
  hasOpenQuestion(session: SessionRef): Promise<boolean>;
  activeGoal(session: SessionRef): Promise<Goal | undefined>;
  /** The text of the agent's last message in the session, or "". Asked of the host, never cached. */
  lastReply(session: SessionRef): Promise<string>;
}

/** Refuses a tool call from `onToolBefore`. The agent sees the message verbatim. */
export class ToolRefusal extends Error {
  override readonly name = "ToolRefusal";
}
