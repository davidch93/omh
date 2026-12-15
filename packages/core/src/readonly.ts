// The read-only rules every helper shares: the Scouts (#23), the Critic (#20) and the plan agent's
// shell (#29). Spike #8 measured each writing form they refuse, under a project that allows all.
import type { HelperPermissions } from "./host/types";

/**
 * Commands that only read. A deny refuses a flag that writes a file (`--output`, `-fprint`, `-fls`),
 * runs another program (`--pre`, `-exec`, `-ok`), deletes, or follows a file without end, which
 * would leave a job running that holds the quest at `build` (#6).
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
  ],
  deny: [
    "*--output*",
    "rg *--pre*",
    "find *-exec*",
    "find *-execdir*",
    "find *-ok*",
    "find *-delete*",
    "find *-fprint*",
    "find *-fls*",
    "tail *-f*",
    "tail *-F*",
    "tail *--follow*",
  ],
};

export const READ_ONLY = { edit: "deny", shell: READ_ONLY_SHELL } satisfies HelperPermissions;
