// The helpers' read-only rules: those that the Scouts (#23) and the Critic (#20) share, and what the
// Critic may not open besides. Spike #8 measured each writing form they refuse, under a project that
// allows all.
import type { HelperPermissions } from "./host/types";

/**
 * Commands that only read. A deny refuses a flag that writes a file (`--output`, `-fprint`, `-fls`),
 * runs another program (`--pre`, `--hostname-bin`, `-exec`, `-ok`), opens a browser (`--web`) or
 * deletes. It also refuses what can outlast the host's two minutes, after which the host leaves it
 * running in the background, where it holds the quest at `build` (#6): following a file without end,
 * and a `find` over the whole disk or home directory.
 *
 * `gh` connects to any host an address names, and an issue's text could ask for one that carries a
 * secret. A host is named by `host/owner/repo` or a URL, which take two slashes, or by
 * `git@host:owner/repo` (#82).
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
    "find / *",
    "find ~ *",
    "find ~/ *",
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
 * The Critic's own. A review starts by itself, with nobody there to answer, so it may not open what the
 * host by default asks its user about: a `.env` file (#159). In the shell, one in a folder is closed
 * only to the commands that print a file: a pattern takes `\` for `/`, so for any command it would also
 * refuse a search for `process\.env`.
 */
export const CRITIC_PERMISSIONS = {
  ...READ_ONLY,
  shell: {
    ...READ_ONLY_SHELL,
    deny: [...READ_ONLY_SHELL.deny, "* .env*", "cat */.env*", "head */.env*", "tail */.env*"],
  },
  read: { deny: ["*.env", "*.env.*"], except: ["*.env.example"] },
} satisfies HelperPermissions;

/**
 * `prompt` with its `{{shell}}` naming the commands a helper may run. The host's refusal names none,
 * so a helper that is not told them guesses.
 */
export function withShell(prompt: string): string {
  const commands = READ_ONLY_SHELL.allow.map((command) => `\`${command}\``).join(", ");
  return prompt.replaceAll("{{shell}}", commands);
}
