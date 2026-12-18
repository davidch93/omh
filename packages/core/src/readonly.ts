// The read-only rules every helper shares: the Scouts (#23), the Critic (#20) and the plan agent's
// shell (#29). Spike #8 measured each writing form they refuse, under a project that allows all.
import type { HelperPermissions } from "./host/types";

/**
 * Commands that only read. A deny refuses a flag that writes a file (`--output`, `-fprint`, `-fls`),
 * runs another program (`--pre`, `--hostname-bin`, `-exec`, `-ok`), opens a browser (`--web`),
 * deletes, or follows a file without end, which would leave a job running that holds the quest at
 * `build` (#6).
 *
 * `gh` connects to any host an address names, with no login there, and an issue's text could ask for
 * one that carries a secret. It reads a host from three forms: `host/owner/repo` and a URL, which take
 * two slashes, and `git@host:owner/repo` (#82).
 */
export const READ_ONLY_SHELL = {
  allow: [
    "rg",
    "grep",
    "ls",
    "cat",
    "head",
    "tail",
    "wc",
    "find",
    "git log",
    "git diff",
    "git show",
    "git blame",
    "git status",
    "gh issue view",
    "gh pr view",
  ],
  deny: [
    "*--output*",
    "rg *--pre*",
    "rg *--hostname-bin*",
    "find *-exec*",
    "find *-execdir*",
    "find *-ok*",
    "find *-delete*",
    "find *-fprint*",
    "find *-fls*",
    "tail *-f*",
    "tail *-F*",
    "tail *--follow*",
    "gh */*/*",
    "gh *git@*",
    "gh * --web*",
    "gh * -w*",
    "gh * -cw*",
  ],
};

export const READ_ONLY = { edit: "deny", shell: READ_ONLY_SHELL } satisfies HelperPermissions;

/**
 * `prompt` with its `{{shell}}` naming the commands a helper may run. The host's refusal names none,
 * so a helper that is not told them guesses.
 */
export function withShell(prompt: string): string {
  const commands = READ_ONLY_SHELL.allow.map((command) => `\`${command}\``).join(", ");
  return prompt.replaceAll("{{shell}}", commands);
}
