// What crosses the port, in OMH's words: each payload is a Zod schema with its type inferred, so the
// adapter parses host data where it enters. Options that carry a signal or a caller's schema are
// plain interfaces, at the end of the file.
import { z } from "zod";

/**
 * Every agent id OMH names. `plan`, `explore` and `general` are the host's own agents: OMH transforms
 * `explore`.
 */
export const AGENT = {
  conductor: "conductor",
  critic: "critic",
  plan: "plan",
  explore: "explore",
  general: "general",
} as const;

const AgentIdSchema = z.enum(AGENT);
export type AgentId = z.infer<typeof AgentIdSchema>;

/** Ends one registration. A second call does nothing. */
export type Release = () => Promise<void>;

/** A child session, such as a subagent's or the Critic's, carries the id of the one that started it. */
const SessionRefSchema = z.object({
  id: z.string().min(1),
  parentID: z.string().min(1).optional(),
});
export type SessionRef = z.infer<typeof SessionRefSchema>;

/** The host's id for what a payload reports, so a hook that fires twice can be told apart. */
const HostId = z.string().min(1);

/** Names a prompt or a tool call across sessions: the host's `id` is unique only within its own. */
export const deliveryKey = ({ session, id }: { session: SessionRef; id: string }): string =>
  JSON.stringify([session.id, id]);

const Count = z.number().int().nonnegative();

/**
 * What a session has spent since it opened: running totals, not one request's increment, so a
 * repeated report changes nothing and a lost one is made up by the next. A meter books the difference.
 */
const Spent = z.object({
  /** Every input token not read from the cache, cache writes included. */
  input: Count,
  cacheRead: Count,
  /** Reasoning tokens included. */
  output: Count,
  /** Priced from the model's configured cost, so 0 for a model the config gives none. */
  usd: z.number().nonnegative(),
});

/**
 * `agent` is the agent the session runs, which may be one OMH does not name. A helper's first message
 * comes here too, its session carrying `parentID`.
 */
export const UserPromptSchema = z.object({
  id: HostId,
  session: SessionRefSchema,
  text: z.string(),
  agent: z.string().min(1),
  /** Before this prompt, by any agent, whether or not OMH was running. */
  spent: Spent,
});
export type UserPrompt = z.infer<typeof UserPromptSchema>;

/**
 * A session stopped, possibly with jobs still running. Each job's end wakes the session again. A
 * Scout's stop comes here too, its session carrying `parentID`.
 */
export const IdleSchema = z.object({
  session: SessionRefSchema,
  /** The agent the session runs, which may be one OMH does not name. */
  agent: z.string().min(1),
  /** The session's directory as the host names it, so perhaps through a link. */
  cwd: z.string().min(1),
  background: z.object({
    /**
     * Jobs whose end brings this session a report it has not read: its Scouts and other subagents, a
     * job one of them left running, if that Scout then reports again, and its own jobs other than
     * shells.
     */
    reports: Count,
    /**
     * Shells this session left running, sent to the background by the agent, the user or their timeout,
     * and a server that a subagent left: the line of each, as the host runs it. Their end wakes the
     * session too, but a server's never comes.
     */
    shells: z.array(z.string()),
  }),
});
export type Idle = z.infer<typeof IdleSchema>;

/**
 * What a tool does, read from the host's tool name by the adapter's one map. A `read` call changes
 * nothing: it reads, searches or asks the user. A `schedule` call manages automations, or changes a
 * project, which can set its setup script: the host runs either's shell command later, with no tool
 * hook (#5). A `session` call starts a session of its own, on any agent, or prompts one, and the work
 * done there is that session's. A `delegate` call, a script's or the one that starts a subagent, changes
 * nothing itself: each call made in it is reported on its own.
 */
const ToolKindSchema = z.enum([
  "shell",
  "edit",
  "read",
  "schedule",
  "session",
  "delegate",
  "other",
]);
export type ToolKind = z.infer<typeof ToolKindSchema>;
const KIND = ToolKindSchema.enum;

const ToolCallBase = z.object({
  /** The same in `onToolBefore` and `onToolAfter` for one call, and unique within its session. */
  id: HostId,
  /**
   * The same for every call of one model response. The host runs those side by side, and the
   * session's next step starts once each has ended, moved to the background or been refused (#85).
   */
  step: HostId,
  session: SessionRefSchema,
  /** The host's name for the tool, for the trace and notices only. Code branches on `kind`. */
  tool: z.string().min(1),
  /** The agent that made the call, which may be one OMH does not name. */
  agent: z.string().min(1),
});

export const ToolCallSchema = z.discriminatedUnion("kind", [
  ToolCallBase.extend({
    kind: z.literal(KIND.shell),
    command: z.string(),
    /** Absolute: where the command runs, which the call may set apart from the session's directory. */
    cwd: z.string().min(1),
  }),
  ToolCallBase.extend({
    kind: z.literal(KIND.edit),
    /** Absolute. */
    paths: z.array(z.string().min(1)),
  }),
  ToolCallBase.extend({ kind: z.literal(KIND.read) }),
  ToolCallBase.extend({ kind: z.literal(KIND.schedule) }),
  ToolCallBase.extend({ kind: z.literal(KIND.session) }),
  ToolCallBase.extend({ kind: z.literal(KIND.delegate) }),
  ToolCallBase.extend({ kind: z.literal(KIND.other) }),
]);
export type ToolCall = z.infer<typeof ToolCallSchema>;

/**
 * One of an agent's questions, with the options it gave, and what the user answered: the options they
 * picked, or their own text.
 */
const AnsweredSchema = z.object({ question: z.string().min(1), answer: z.string().min(1) });

/**
 * What the host reported for a shell call. Both numbers are `null` for other tools and for a call
 * that failed, such as one the user interrupted. `exitCode` is also `null` when a signal ended the
 * command or it moved to the background.
 */
export const ToolResultSchema = z.object({
  exitCode: z.number().int().nullable(),
  /** Both streams. A long output keeps its start and its end. */
  output: z.string(),
  /** For a call that asked the user: each question they answered, so none if the call failed. */
  answered: z.array(AnsweredSchema).optional(),
  /** How long the command ran, as the host timed it. */
  ms: z.number().nonnegative().nullable(),
  /** The call ran with `pipefail` on, as an `onToolBefore` handler asked. Never true for another call. */
  pipefail: z.boolean(),
});
export type ToolResult = z.infer<typeof ToolResultSchema>;

/**
 * Whether a call that has reported may still be at work: its command moved to the background, or a
 * signal ended it. A call that failed, such as one the user interrupted, reports no time either.
 */
export const mayStillRun = ({ exitCode, ms }: Pick<ToolResult, "exitCode" | "ms">): boolean =>
  exitCode === null && ms !== null;

/** What an `onToolBefore` handler may change about a shell call it lets run. */
export const ToolChangeSchema = z.object({
  /**
   * Keeps the command in the foreground at least this long. Past its timeout the host moves it to
   * the background, and its exit code then reaches no hook. Left out, the call keeps its own.
   */
  timeoutMs: z.number().int().positive().optional(),
  /**
   * Runs the call with `pipefail` on, so a pipeline reports the exit code of its first command that
   * fails, not its last one's. The host has no such option, and a shell without it would ignore
   * the request, so the call's `ToolResult.pipefail` says whether it ran so.
   */
  pipefail: z.boolean().optional(),
  /**
   * Runs this line in place of the agent's. It holds only where the call runs with `pipefail`, so
   * a result with `pipefail` ran it, and the call that hooks and the agent read keeps the agent's
   * own.
   */
  command: z.string().min(1).optional(),
});
export type ToolChange = z.infer<typeof ToolChangeSchema>;

/** The session's totals after a model request. */
export const UsageUpdateSchema = Spent.extend({ session: SessionRefSchema });
export type UsageUpdate = z.infer<typeof UsageUpdateSchema>;

const OneLineSchema = z.string().regex(/^[^\r\n]+$/);

/** An answer carries the chosen option's `id`; the user sees its `label`. */
export const QuestionSchema = z.object({
  /** What it is about, for a place that shows no more, such as the error of a script's run. */
  title: OneLineSchema,
  text: z.string().min(1),
  options: z.array(z.object({ id: z.string().min(1), label: z.string().min(1) })).min(1),
});
export type Question = z.infer<typeof QuestionSchema>;

/** `dismissed` covers every way no answer came: the user closed the question, or the call aborted. */
export const AnswerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("option"), id: z.string().min(1) }),
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({ kind: z.literal("dismissed") }),
]);
export type Answer = z.infer<typeof AnswerSchema>;

/** What `postNotice` posts: the user sees `label` as one line, and the agent reads only `text`. */
export const NoticeSchema = z.object({
  label: OneLineSchema,
  text: z.string().min(1),
  /** Nothing for the agent to act on, so the run ends instead of continuing (`postNotice`). */
  quiet: z.boolean().optional(),
  /** Posted from an `onUserPrompt` handler, and read with that prompt (`postNotice`). */
  withPrompt: z.boolean().optional(),
});
export type Notice = z.infer<typeof NoticeSchema>;

const GoalSchema = z.object({ text: z.string() });
export type Goal = z.infer<typeof GoalSchema>;

/**
 * A shell allowlist names commands by their first words, such as `git log`, and denies the rest. A
 * line runs only when it is plain commands, each of them allowed: it redirects, expands and sets
 * nothing, and the agent does not send it to the background. A `deny` pattern refuses a command that
 * `allow` names, `*` matching any text, however the command is quoted: `*--output*`. Every deny holds
 * even where the project's rules or the session's allow more.
 */
const PermissionsSchema = z.object({
  edit: z.enum(["allow", "deny"]).optional(),
  shell: z
    .union([
      z.enum(["allow", "deny"]),
      z.object({
        allow: z.array(z.string().min(1)),
        deny: z.array(z.string().min(1)).optional(),
      }),
    ])
    .optional(),
  /** The agents it may not start as subagents. On any other, the host's rules decide. */
  subagents: z.object({ deny: z.array(AgentIdSchema) }).optional(),
});
export type Permissions = z.infer<typeof PermissionsSchema>;

/**
 * A field left out keeps the host's value. `name` and `color` come from the cast in `@omh/assets`.
 * `prompt` comes after the host's own prompt and never replaces it, since that prompt holds the
 * host's tool guidance, and the model reads it under the agent's id, never its `name` (#23). A
 * transform of a host agent starts with no `prompt` and no `permissions`, and what it sets comes
 * after the host's instructions and rules. The rules of an agent OMH registers or transforms, the
 * host's and OMH's, hold even where the project's rules or the session's allow more. An `internal`
 * agent is started only by `createHelper`: no picker lists it, and the subagent tool refuses it.
 */
export const AgentDefSchema = z.object({
  id: AgentIdSchema,
  mode: z.enum(["primary", "subagent", "internal"]),
  /**
   * A session that names no agent runs this one, unless the user's config names a default. For one
   * primary agent at most: the host passes over any other, and runs its own default.
   */
  default: z.boolean().optional(),
  prompt: z.string().optional(),
  model: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  permissions: PermissionsSchema.optional(),
});
export type AgentDef = z.infer<typeof AgentDefSchema>;

/**
 * A slash command, which the user sends as `/name` with any text after it. One of the user's or the
 * project's by the same name runs in its place.
 */
export interface CommandDef {
  name: string;
  /** The menu that opens on `/` shows it, and searches it too. */
  description: string;
  /** The session runs this agent from then on. */
  agent: AgentId;
  /** The prompt it sends, for what the user typed after the name: empty when they typed nothing. */
  text: (typed: string) => string;
}

/** `exitCode` is `null` when the run timed out, was aborted or never started. */
const ExecResultSchema = z.object({
  exitCode: z.number().int().nullable(),
  /** Both streams, as the command wrote them. A long output keeps its end. */
  output: z.string(),
  ms: z.number().nonnegative(),
  timedOut: z.boolean(),
});
export type ExecResult = z.infer<typeof ExecResultSchema>;

/**
 * `refused`: a permission rule, or the user when a rule asks them, did not let OMH run the command, so
 * nothing ran. An abort while the user is asked gives it too.
 */
export type ExecOutcome = ({ kind: "ran" } & ExecResult) | { kind: "refused" };

export interface ExecOptions {
  cwd: string;
  timeoutMs: number;
  signal: AbortSignal;
  /** The session whose shell commands the run stands in for: it gets their environment and rules. */
  session: SessionRef;
}

/**
 * A helper only reads (invariant 1): besides reading, searching and `submit`, it may use only the
 * shell these allow.
 */
export type HelperPermissions = Omit<Permissions, "subagents"> & {
  edit: "deny";
  shell: "deny" | { allow: string[]; deny?: string[] };
  /**
   * The files that its `read` may not open, as patterns for a path in the project. `except` opens one
   * that `deny` names, and lifts no rule of the user's. A search asks for no path, so none holds it.
   */
  read?: { deny: string[]; except: string[] };
};

export interface HelperOptions<T> {
  /**
   * The helper's session reports it as `parentID`, but the host never links the two: nothing the
   * helper says or leaves running reaches the parent's context, its stops or its jobs.
   */
  parent: SessionRef;
  agent: AgentId;
  /** The helper's first message. */
  prompt: string;
  /**
   * `provider/model`, with `#level` after it for an effort level. Left out, it is the one the user's
   * config gives the agent, else that of the parent's last reply, at the model's default level.
   */
  model?: string;
  permissions: HelperPermissions;
  /**
   * The one tool the helper answers through. The host returns each schema error to the helper but
   * caps none, so the adapter ends the helper at `maxInvalid` refused submits.
   */
  submit: { description: string; schema: z.ZodType<T>; maxInvalid: number };
  timeoutMs: number;
  signal: AbortSignal;
}

/**
 * When the result comes, the helper's session is gone, with any job it left running. `failed` is a
 * helper that ended without a submit its schema accepts, such as one whose model is unavailable.
 */
export type HelperResult<T> = (
  | { kind: "submitted"; value: T }
  | { kind: "timedOut" }
  | { kind: "aborted" }
  | { kind: "failed"; reason: string }
) & {
  /** What it ran on, written as `HelperOptions.model` is. Absent when it had none to run on. */
  model?: string;
};
