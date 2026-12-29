// OMH's `Permissions` as OpenCode's permission rules, and the host's own match (#8).
import type { HelperPermissions, Permissions } from "@omh/core";
import { z } from "zod";
import { SUBMIT_TOOL } from "../vocabulary";
import { nameOf, type PlainCommand } from "./shell-line";

export interface Rule {
  action: string;
  resource: string;
  effect: "allow" | "deny" | "ask";
}

export const SHELL = "shell";
const EDIT = "edit";
const READ = "read";
/** Asked with the started agent's id, by the subagent tool and by Code Mode's `agent()` (#23). */
const SUBAGENT = "subagent";

const rule = (effect: Rule["effect"], action: string, resource = "*"): Rule => ({
  action,
  resource,
  effect,
});

/**
 * Appended after an agent's own rules, so OMH's come last and win. A field left out adds no rule,
 * so there the agent's own stay.
 */
export function agentRules(permissions: Permissions): Rule[] {
  const rules: Rule[] = [];
  if (permissions.edit) rules.push(rule(permissions.edit, EDIT));
  const { shell, subagents } = permissions;
  if (typeof shell === "string") rules.push(rule(shell, SHELL));
  else if (shell) rules.push(rule("deny", SHELL), ...allowlist(shell));
  if (subagents) rules.push(...subagents.deny.map((id) => rule("deny", SUBAGENT, id)));
  return rules;
}

/** A helper's: no tool but reading, searching, `submit` and the shell its caller allows. */
export function helperRules({ shell, read }: HelperPermissions): Rule[] {
  return [
    rule("deny", "*"),
    ...[READ, "glob", "grep", SUBMIT_TOOL].map((tool) => rule("allow", tool)),
    ...(read?.deny ?? []).map((path) => rule("deny", READ, path)),
    ...(read?.except ?? []).map((path) => rule("allow", READ, path)),
    ...(shell === "deny" ? [] : allowlist(shell)),
  ];
}

/**
 * The host checks each command of a line on its own, but a redirect or a writing flag stays inside
 * its command's resource: `*>*` and the caller's patterns refuse those (#8).
 */
function allowlist(shell: { allow: string[]; deny?: string[] | undefined }): Rule[] {
  return [
    ...shell.allow.map((command) => rule("allow", SHELL, `${command} *`)),
    rule("deny", SHELL, "*>*"),
    ...(shell.deny ?? []).map((pattern) => rule("deny", SHELL, pattern)),
  ];
}

/**
 * The host's wildcard, as its binary matches: `*` is any text, `?` one character, and a
 * pattern ending in ` *` also matches the command alone, so `git log *` allows `git log`.
 */
export function matches(value: string, pattern: string): boolean {
  let source = pattern
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  if (source.endsWith(" .*")) source = `${source.slice(0, -3)}( .*)?`;
  return new RegExp(`^${source}$`, "s").test(value.replaceAll("\\", "/"));
}

/** The effect of the last rule that matches, as the host decides; `undefined` when none does. */
export function decide(
  rules: readonly Rule[],
  action: string,
  resource: string
): Rule["effect"] | undefined {
  let effect: Rule["effect"] | undefined;
  for (const r of rules) {
    if (matches(action, r.action) && matches(resource, r.resource)) effect = r.effect;
  }
  return effect;
}

/**
 * Whether `rules` leave `action` no resource: a deny of all, and nothing after it that opens one. An
 * action they open in part passes, since its permission check sees the resource and decides.
 */
export function closes(rules: readonly Rule[], action: string): boolean {
  let closed = false;
  for (const r of rules) {
    if (!matches(action, r.action)) continue;
    if (r.effect !== "deny") closed = false;
    else if (r.resource === "*") closed = true;
  }
  return closed;
}

/**
 * Why `rules` refuse a check the host allowed, or `undefined`. A shell check's resources are the
 * commands the host split the line into, so the message names each refused command.
 */
export function refusal(
  agent: string,
  action: string,
  resources: readonly string[],
  rules: readonly Rule[]
): string | undefined {
  const denied = resources.filter((resource) => decide(rules, action, resource) === "deny");
  return denied.length === 0 ? undefined : refusalText(agent, action, denied);
}

function refusalText(agent: string, action: string, denied: readonly string[]): string {
  const what = action === SHELL ? "run" : action === SUBAGENT ? "start" : `use ${action} on`;
  return `OMH: the ${agent} agent may not ${what} ${denied.join(", ")}.`;
}

/** What an agent that only reads is told when its script sends to a web address. */
export const sendRefusal = (agent: string, method: string) =>
  `OMH: the ${agent} agent only reads the web, so its script may send no ${method} request.`;

/** What the host puts beside the address, for a script's `fetch` alone. */
const FetchSchema = z.object({ method: z.string() });

/**
 * Why an agent that only reads may not make a web request, or `undefined`. Its permission is the one
 * for opening a page, and its rules see the address alone, but a script's `fetch` can also send.
 */
export function fetchRefusal(agent: string, action: string, metadata: unknown): string | undefined {
  if (action !== "webfetch") return undefined;
  const { data } = FetchSchema.safeParse(metadata);
  if (!data || data.method === "GET" || data.method === "HEAD") return undefined;
  return sendRefusal(agent, data.method);
}

/** What an agent reads when its line is more than plain commands. */
export const LINE_REFUSAL =
  "OMH: this agent's shell runs plain commands only, joined by `|`, `&&`, `||`, `;` or a newline. " +
  "It takes no redirect, variable, `$(…)`, loop or subshell, and a `{` only in quotes.";

/** What the agent reads, and for the debug log the name of each command it was refused. */
export interface LineRefusal {
  message: string;
  commands: string[];
}

/**
 * Why `rules` refuse a line's commands as OMH reads them, or `undefined`. The host checks the commands
 * it finds in a line, as they are typed, and passes over the rest: `export GIT_EXTERNAL_DIFF=…; git
 * diff` could run any program, and `find -ex''ec` gets past a deny of `-exec` (#82). A `cd` is no
 * command to it either, and `outside.ts` judges where one leads.
 */
export function lineRefusal(
  agent: string,
  commands: readonly PlainCommand[],
  rules: readonly Rule[]
): LineRefusal | undefined {
  const denied = commands.filter(
    (command) => nameOf(command) !== "cd" && decide(rules, SHELL, command.read) === "deny"
  );
  if (denied.length === 0) return undefined;
  const lines = denied.map(({ read }) => read);
  return { message: refusalText(agent, SHELL, lines), commands: denied.map(nameOf) };
}
