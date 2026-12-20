// OMH's `Permissions` as OpenCode's permission rules, and the host's own match (#8).
import type { HelperPermissions, Permissions } from "@omh/core";
import { commandsOf } from "./shell-line";
import { kindOf, SUBMIT_TOOL } from "./vocabulary";

export interface Rule {
  action: string;
  resource: string;
  effect: "allow" | "deny" | "ask";
}

const SHELL = "shell";
const EDIT = "edit";
/** Asked with the started agent's id, by the subagent tool and by Code Mode's `agent()` (#23). */
const SUBAGENT = "subagent";

const rule = (effect: Rule["effect"], action: string, resource = "*"): Rule => ({
  action,
  resource,
  effect,
});

/**
 * Appended after an agent's own rules, so OMH's come last and win. A field left out adds no rule:
 * the plan agent keeps the host's `edit` rule for its plan file (#29).
 */
export function agentRules(permissions: Permissions): Rule[] {
  const rules: Rule[] = [];
  if (permissions.edit) rules.push(rule(permissions.edit, EDIT));
  const { shell, subagents } = permissions;
  if (typeof shell === "string") rules.push(rule(shell, SHELL));
  else if (shell) rules.push(rule("deny", SHELL), ...allowlist(shell));
  if (subagents) {
    rules.push(rule("deny", SUBAGENT), ...subagents.map((id) => rule("allow", SUBAGENT, id)));
  }
  return rules;
}

/** A helper's session: no tool but reading, searching, `submit` and the shell its caller allows. */
export function helperRules(permissions: HelperPermissions): Rule[] {
  return [
    rule("deny", "*"),
    ...["read", "glob", "grep", SUBMIT_TOOL].map((tool) => rule("allow", tool)),
    ...(permissions.shell === "deny" ? [] : allowlist(permissions.shell)),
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
 * Whether `rules` leave `tool` no resource: a deny of all, and nothing after it that opens one. A
 * tool they open in part passes, since its permission check sees the resource and decides.
 */
export function closes(rules: readonly Rule[], tool: string): boolean {
  // The host asks for every tool that edits as `edit`, and for any other by its own name.
  const action = kindOf(tool).kind === "edit" ? EDIT : tool;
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
  if (denied.length === 0) return undefined;
  const what = action === SHELL ? "run" : action === SUBAGENT ? "start" : `use ${action} on`;
  return `OMH: the ${agent} agent may not ${what} ${denied.join(", ")}.`;
}

/** What an agent reads when its line is more than plain commands. */
export const LINE_REFUSAL =
  "OMH: this agent's shell runs plain commands only, joined by `|`, `&&`, `||`, `;` or a newline. " +
  "It takes no redirect, variable, `$(…)`, loop or subshell, and a `{` only in quotes.";

/**
 * Why `rules` refuse a shell line as OMH reads it, or `undefined`. The host checks the commands it
 * finds in a line, as they are typed, and passes over the rest: `export GIT_EXTERNAL_DIFF=…; git diff`
 * could run any program, and `find -ex''ec` gets past a deny of `-exec` (#82). It passes over a `cd`
 * too, which is harmless on a plain line.
 */
export function lineRefusal(
  agent: string,
  line: string,
  rules: readonly Rule[]
): string | undefined {
  const commands = commandsOf(line);
  if (!commands) return LINE_REFUSAL;
  const checked = commands.filter((command) => !/^cd(?: |$)/.test(command));
  return refusal(agent, SHELL, checked, rules);
}
