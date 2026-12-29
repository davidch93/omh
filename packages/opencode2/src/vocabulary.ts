// The one place that reads OpenCode's tool names, argument keys and token counts into OMH's words
// (rule 1).
import { resolve } from "node:path";
import {
  type Idle,
  type SessionRef,
  type ToolCall,
  ToolCallSchema,
  type ToolKind,
  type ToolResult,
  type UserPrompt,
} from "@omh/core";
import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import { z } from "zod";
import type { Validate } from "./safety";
import { atLeast } from "./version";

/**
 * Every tool OpenCode offers in the releases OMH supports, and what it does (#5, #7). The host
 * repairs a model's alias, such as `bash`, before any hook runs, so only these names arrive. The
 * host check fails on a release that offers one this map leaves out.
 */
const TOOLS: Readonly<Record<string, ToolKind>> = {
  shell: "shell",
  edit: "edit",
  write: "edit",
  // Offered to GPT-family models instead of `edit` and `write`.
  patch: "edit",
  read: "read",
  glob: "read",
  grep: "read",
  // Up to 2.6: from 2.7.0 a script's `fetch` takes its place, which only its permission sees.
  webfetch: "read",
  websearch: "read",
  // It waits for the user, for as long as they take.
  question: "read",
  skill: "other",
  subagent: "delegate",
  // A script reaches files only through the calls it makes: its runtime has no file system (#163).
  execute: "delegate",
  // The rest are Code Mode's, called from an `execute` script. Since 2.6.0 these two are on by
  // default, and take any agent, so a session they reach can edit and push.
  opencode_session_create: "session",
  opencode_session_prompt: "session",
  opencode_session_interrupt: "other",
  opencode_session_move: "other",
  opencode_session_rename: "other",
  opencode_worktree_create: "other",
  opencode_worktree_list: "other",
  opencode_worktree_remove: "other",
  opencode_models: "other",
  opencode_list_mcp_events: "other",
  opencode_list_mcp_resources: "other",
  opencode_read_mcp_resource: "other",
  classify: "other",
  generate_image: "other",
  generate_video: "other",
};

/**
 * Code Mode's `automation` namespace, called from an `execute` script: `automation_create`,
 * `automation_run` and the rest. Each name is a `schedule` call, so one added later is too (#5, #23).
 */
const AUTOMATION_PREFIX = "automation_";

/** OMH's own tool, the one a helper answers through (#8). */
export const SUBMIT_TOOL = "submit";

/**
 * Code Mode's `opencode.session` namespace. A name in it that `TOOLS` leaves out counts as a
 * `session` call, so a patch release that adds a way into another session opens nothing.
 */
const SESSION_PREFIX = "opencode_session_";

/** For a name not on the list `known` is false, so the caller can log it. */
export function kindOf(tool: string): { kind: ToolKind; known: boolean } {
  if (tool.startsWith(AUTOMATION_PREFIX)) return { kind: "schedule", known: true };
  const kind = TOOLS[tool];
  if (kind) return { kind, known: true };
  return { kind: tool.startsWith(SESSION_PREFIX) ? "session" : "other", known: false };
}

/**
 * The permission that a script's request to OpenCode's own API asks, from 2.7.0, with the request as
 * its resource: `POST /api/session`. No tool hook sees one.
 */
export const API_PERMISSION = "opencode_api";

/**
 * What a script's request to OpenCode's own API does that OMH gates. `undefined` for any other request,
 * and for any other permission check. It goes by any part of the path, so by a new route of these too.
 * That takes in a session's own agent, the answer to a question, and a project's setup script, which
 * runs when a script makes a worktree. The host check fails on a new route of any other kind.
 */
export function requestKind({
  action,
  resources: [request = ""],
}: Pick<PermissionEvaluation, "action" | "resources">): "schedule" | "session" | undefined {
  const [method, path = ""] = request.split(" ");
  if (action !== API_PERMISSION || method === "GET") return undefined;
  const parts = path.split("/");
  if (parts.includes("automation") || parts.includes("project")) return "schedule";
  return parts.includes("session") ? "session" : undefined;
}

/** The host's call id is the model provider's, which can repeat in a session; the pair is unique. */
export function callId(messageID: string, id: string): string {
  return `${messageID}/${id}`;
}

/** A model as the host names it. `variant` is its effort level. */
export interface ModelRef {
  providerID: string;
  id: string;
  variant?: string;
}

/**
 * A model as OMH's options name it, which is how the host's own config does: `provider/model`, with
 * `#level` after it for an effort level. The model id may hold a `/`.
 */
export function modelRef(model: string): ModelRef | undefined {
  const [, providerID, id, variant] = /^([^/]+)\/([^#]+)(?:#(.+))?$/.exec(model) ?? [];
  if (!providerID || !id) return undefined;
  return { providerID, id, ...(variant ? { variant } : {}) };
}

/** The same model, written the way `modelRef` reads it. */
export function modelName(ref: Omit<ModelRef, "variant"> & { variant?: string | undefined }) {
  return `${ref.providerID}/${ref.id}${ref.variant ? `#${ref.variant}` : ""}`;
}

export const DEFAULT_SHELL_TIMEOUT_MS = 120_000;

const ShellArgsSchema = z.looseObject({
  command: z.string(),
  workdir: z.string().optional(),
  timeout: z.number().optional(),
  background: z.boolean().optional(),
  /** From 2.7.0: a server for the user, which goes to the background too, and which no report ends. */
  persistent: z.boolean().optional(),
});
export type ShellArgs = z.infer<typeof ShellArgsSchema>;

const PathArgsSchema = z.looseObject({ path: z.string().min(1) });
const PatchArgsSchema = z.looseObject({ patchText: z.string() });

/** What the tool hooks carry about a call. */
export interface ToolSite {
  tool: string;
  messageID: string;
  id: string;
  agent: string;
  input: unknown;
}

/** `directory` is the session's at the time of the call: relative paths and `workdir` resolve there. */
export function toToolCall(
  site: ToolSite,
  session: SessionRef,
  directory: string,
  validate: Validate
): ToolCall | undefined {
  const { messageID, tool, agent } = site;
  const base = { id: callId(messageID, site.id), step: messageID, session, tool, agent };
  const { kind } = kindOf(site.tool);
  if (kind === "shell") {
    const args = validate("shell call", ShellArgsSchema, site.input);
    if (!args) return undefined;
    const cwd = resolve(directory, args.workdir ?? ".");
    return validate("tool call", ToolCallSchema, { ...base, kind, command: args.command, cwd });
  }
  if (kind === "edit") {
    const paths = editedPaths(site, validate)?.map((path) => resolve(directory, path));
    if (!paths) return undefined;
    return validate("tool call", ToolCallSchema, { ...base, kind, paths });
  }
  return validate("tool call", ToolCallSchema, { ...base, kind });
}

/** A request that `requestKind` gates, as the call that the tool for it would make. */
export function toRequestCall(
  { action, resources: [request], source }: PermissionEvaluation,
  made: Pick<ToolCall, "kind" | "session" | "agent">,
  validate: Validate
): ToolCall | undefined {
  // One script can make several, all under its own call's id.
  const id = source && `${callId(source.messageID, source.id)}/${request}`;
  const call = { ...made, id, step: source?.messageID, tool: action };
  return validate("api request", ToolCallSchema, call);
}

/** A shell call's arguments, or undefined for any other call. */
export function shellArgs(site: Pick<ToolSite, "tool" | "input">): ShellArgs | undefined {
  if (kindOf(site.tool).kind !== "shell") return undefined;
  const parsed = ShellArgsSchema.safeParse(site.input);
  return parsed.success ? parsed.data : undefined;
}

/** Whether the shell call goes to the background at once, and so reports no exit code. */
export const inBackground = ({ background, persistent }: ShellArgs): boolean =>
  background === true || persistent === true;

function editedPaths(site: ToolSite, validate: Validate): string[] | undefined {
  if (site.tool !== "patch") {
    const args = validate("edit call", PathArgsSchema, site.input);
    return args && [args.path];
  }
  const patch = validate("patch call", PatchArgsSchema, site.input);
  return patch && patchPaths(patch.patchText);
}

const PATCH_HEADER = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;

/** Every path a patch names, once each, in order: a move names the old path and the new. */
export function patchPaths(patchText: string): string[] {
  const paths = [...patchText.matchAll(PATCH_HEADER)].map((match) => (match[1] ?? "").trim());
  return [...new Set(paths.filter((path) => path !== ""))];
}

const ShellOutputSchema = z.object({
  exitCode: z.number().int().nullable(),
  wallTimeSeconds: z.number().nonnegative(),
  output: z.string(),
});

/** What `execute.after` carries for a call, as #5 measured it on 2.5.1. */
export type ToolOutcome =
  | { status: "completed"; result: { output?: unknown; content?: unknown } }
  | { status: "error"; error: { message: string } };

/**
 * A shell call reports its exit code, output and run time. A failed call, such as one the user
 * interrupted, and every other tool report only their text.
 */
export function toToolResult(
  kind: ToolKind,
  outcome: ToolOutcome,
  validate: Validate
): { exitCode: number | null; output: string; ms: number | null } | undefined {
  if (outcome.status === "error")
    return { exitCode: null, output: outcome.error.message, ms: null };
  if (kind !== "shell") return { exitCode: null, output: textOf(outcome.result.content), ms: null };
  const shell = validate("shell result", ShellOutputSchema, outcome.result.output);
  if (!shell) return undefined;
  const ms = Math.round(shell.wallTimeSeconds * 1000);
  return { exitCode: shell.exitCode, output: shell.output, ms };
}

const QuestionArgsSchema = z.looseObject({
  questions: z.array(
    z.looseObject({
      question: z.string(),
      options: z
        .array(z.looseObject({ label: z.string(), description: z.string().optional() }))
        .default([]),
    })
  ),
});
/** For each question, the labels that the user picked or the text they typed, or nothing. */
const AnswersSchema = z.looseObject({ answers: z.array(z.array(z.string())) });

/**
 * Each question of a `question` call that the user answered. A label often means little without its
 * description, and an own answer can name an option, so the options come with the question. Read from
 * the call's data: its text leaves them out, and gives `Unanswered` like an answer (#162).
 */
export function answeredIn(
  { tool, input }: Pick<ToolSite, "tool" | "input">,
  outcome: ToolOutcome,
  validate: Validate
): ToolResult["answered"] {
  if (tool !== "question" || outcome.status === "error") return undefined;
  const args = validate("question call", QuestionArgsSchema, input);
  const given = validate("question result", AnswersSchema, outcome.result.output);
  if (!args || !given) return undefined;
  return args.questions.flatMap(({ question, options }, i) => {
    const answer = given.answers[i]?.join(", ");
    if (!answer) return [];
    const offered = options.map(({ label, description }) =>
      description ? `- ${label}: ${description}` : `- ${label}`
    );
    return [{ question: [question, ...offered].join("\n"), answer }];
  });
}

const ContentSchema = z.union([
  z.string(),
  z.array(z.looseObject({ type: z.string(), text: z.string().optional() })),
]);

function textOf(content: unknown): string {
  const parsed = ContentSchema.safeParse(content);
  if (!parsed.success) return "";
  if (typeof parsed.data === "string") return parsed.data;
  return parsed.data
    .flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
    .join("\n");
}

/** A session's running totals, as its info and its usage reports both carry them (#7). */
export interface Usage {
  readonly cost: number;
  readonly tokens: {
    readonly input: number;
    readonly output: number;
    readonly reasoning: number;
    readonly cache: { readonly read: number; readonly write: number };
  };
}

/** The five token fields are disjoint, and their sum is the session's total. */
export function spentOf({ tokens, cost }: Usage): UserPrompt["spent"] {
  return {
    input: tokens.input + tokens.cache.write,
    cacheRead: tokens.cache.read,
    output: tokens.output + tokens.reasoning,
    usd: cost,
  };
}

/** A job still running at a stop, as `experimental.idle` lists it: `sessionID` owns it. */
export interface Job {
  readonly kind: string;
  readonly sessionID: string;
  /** A shell's line as the host runs it, so with what OMH changed in it. */
  readonly command?: string;
}

/**
 * A shell the stopped session owns may be a server that never ends, so it is only a shell. Every
 * other job brings the session a report: its Scouts and other subagents, and up to 2.6 a shell that
 * one of them left running, since that Scout reports again once it ends (#6). From 2.7.0 a subagent
 * holds its report until its shells have ended, but for a server that it leaves for the user. The list
 * doesn't tell that one apart, so there no shell counts as a report. `version` is the host's.
 */
export function backgroundOf(
  session: string,
  jobs: readonly Job[],
  version: string
): Idle["background"] {
  const reportsOnce = atLeast(version, [2, 7, 0]);
  const shells = jobs.filter(
    ({ kind, sessionID }) => kind === "shell" && (reportsOnce || sessionID === session)
  );
  return {
    reports: jobs.length - shells.length,
    shells: shells.map(({ command }) => command ?? ""),
  };
}
