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
  ModelRequest,
  Question,
  Release,
  SessionRef,
  ToolCall,
  ToolResult,
  UsageUpdate,
  UserPrompt,
} from "./types";

/**
 * Every host call OMH makes. Each method wraps the OpenCode 2.5 primitive below, from the rev 4
 * "OpenCode 2.5" table; a row that table lacks names the issue that confirms it.
 *
 * | Method            | OpenCode 2.5 primitive                                                    |
 * | ----------------- | ------------------------------------------------------------------------- |
 * | `onUserPrompt`    | not in the table: #6 confirms that a prompt carries the primary agent     |
 * | `onToolBefore`    | tool `execute.before`: a throw fails that one call as `Tool.Error`        |
 * | `onToolAfter`     | tool `execute.after`: a shell result carries `exitCode` and the output    |
 * | `onIdle`          | `experimental.idle`                                                       |
 * | `onContext`       | the `context` hook, which changes a request's messages                    |
 * | `onCompaction`    | the `compaction` hook                                                     |
 * | `onUsage`         | `session.usage.updated` events                                            |
 * | `registerCommand` | not in the table: #9 confirms how a plugin adds a command                 |
 * | `registerAgent`   | not in the table: #8 confirms how a plugin adds an agent                  |
 * | `transformAgent`  | `agent.transform`                                                         |
 * | `postNotice`      | `session.synthetic`: posted from idle, it continues the same execution    |
 * | `setPinned`       | keyed instruction entries, which survive compaction and revert            |
 * | `ask`             | the `question` tool, built on forms, or `session.form` in plugin context  |
 * | `interrupt`       | `session.interrupt`                                                       |
 * | `createHelper`    | `session.create({ parentID, agent, model, permissions })` + `submit` tool |
 * | `exec`            | none: the adapter runs the command through `run` in `proc.ts`             |
 * | `hasOpenQuestion` | a pending `question` tool call or `session.form` (#6)                     |
 * | `activeGoal`      | `/goal`, which a plugin can read but not set                              |
 */
export interface HostPort {
  onUserPrompt(fn: (session: SessionRef, prompt: UserPrompt) => Promise<void>): Promise<Release>;
  /** A handler refuses the call by throwing `ToolRefusal`. */
  onToolBefore(fn: (call: ToolCall) => Promise<void>): Promise<Release>;
  onToolAfter(fn: (call: ToolCall, result: ToolResult) => Promise<void>): Promise<Release>;
  /** Fires at every stop, including a turn that ends on a question. */
  onIdle(fn: (session: SessionRef) => Promise<void>): Promise<Release>;
  /** Runs on every model request, so `fn` stays pure and deterministic, or the prompt cache breaks. */
  onContext(fn: (request: ModelRequest) => ModelRequest): Promise<Release>;
  onCompaction(fn: (session: SessionRef) => Promise<void>): Promise<Release>;
  onUsage(fn: (usage: UsageUpdate) => void): Promise<Release>;
  registerCommand(
    command: Command,
    fn: (session: SessionRef, args: string) => Promise<void>
  ): Promise<Release>;
  registerAgent(agent: AgentDef): Promise<Release>;
  transformAgent(id: AgentId, fn: (agent: AgentDef) => AgentDef): Promise<Release>;

  /** The session carries on with its run after the notice. */
  postNotice(session: SessionRef, text: string): Promise<void>;
  /** Replaces the entry already under `key`, if any. */
  setPinned(session: SessionRef, key: string, text: string): Promise<void>;
  ask(session: SessionRef, question: Question, options: { signal: AbortSignal }): Promise<Answer>;
  interrupt(session: SessionRef, reason: string): Promise<void>;
  createHelper<T>(options: HelperOptions<T>): Promise<HelperResult<T>>;
  /** OMH's own run of a command, such as the check when no receipt matches the tree. */
  exec(command: string, options: ExecOptions): Promise<ExecResult>;
  /** Counts the agent's questions and forms too, not only OMH's. */
  hasOpenQuestion(session: SessionRef): boolean;
  activeGoal(session: SessionRef): Goal | undefined;
}

/** Refuses a tool call from `onToolBefore`. The agent sees the message verbatim. */
export class ToolRefusal extends Error {
  override readonly name = "ToolRefusal";
}
