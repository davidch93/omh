# The check

The check is the one command that says whether the project's work is good, such as `npm test`. OMH's guarantee is only as good as this command. To set it, see [Set the check](../how-to/set-the-check.md).

## Where OMH finds it

OMH takes the first of these that gives one command:

1. the [`check` option](configuration.md#options)
2. the project's `AGENTS.md`: a section headed Checks or Check, then one headed Validation or Testing
3. the same sections in `CLAUDE.md`
4. your answer to OMH's question, kept for the repo in [`omh/check.json`](files.md)

In a section, OMH reads the shell blocks. With none, it reads the inline code, if the first reads as a command of two words or more. Under any other heading, such as Tests or Build and test, it finds nothing.

**A section that gives several commands names no check.** OMH can't tell which of them say that the work is good. The search ends there, and OMH goes by your answer, or asks.

[See which one OMH took](../how-to/set-the-check.md#see-which-one-omh-took).

## The forms it takes

Write the check as one command, alone. OMH runs it through `sh` with no `pipefail` and records the line's exit code, so nothing on the line may change that code.

| Form                                                      | OMH                                                                              |
| --------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `npm test`                                                | runs it                                                                          |
| `cd web && npm run lint && npm test`                      | runs it: commands joined by `&&` are one check                                   |
| `npm test 2>&1 \| tail -50`                               | drops a trailing `2>&1`, `>/dev/null` or pipe into `tail`, and runs what is left |
| `npm test -- $(git diff --name-only \| grep ts)`          | runs it as written: what stands inside quotes, `$(…)` or backticks doesn't count |
| `npm test; echo done`, `npm test \|\| true`, a line break | takes no check from it                                                           |
| a pipe into anything but `tail`, an `&` at the end, `&>`  | takes no check from it                                                           |
| `CI=1` alone, or a word such as `continue` or `wait`      | takes no check from it: it checks nothing                                        |

When a file or the option has a form that OMH can't take, it goes by your answer, or asks and says why. When you type one, it asks once more.

OMH doesn't judge the command itself: `npm ci` alone passes and proves nothing.

## When OMH runs it

**When no run counts yet for the files as they are**: at a push, and at a stop after files changed. Where the agent's own run counts, OMH runs nothing.

### Which of the agent's runs count

A run has to be the Conductor's own, in the foreground, at the root of the repo, or of the worktree that the session is in. A subagent's doesn't count. For the check `npm test`, its line counts like this:

| The line                                                                              | Counts as         |
| ------------------------------------------------------------------------------------- | ----------------- |
| `npm test`, also after a `cd` to the root, or with `2>&1` or `>/dev/null`             | a pass or failure |
| `npm test \| tail -50`                                                                | a pass or failure |
| `npm run build && npm test`, `npm test \| grep -v ok`                                 | a pass only       |
| `npm test; git status`, `npm test && git commit -am x`                                | a pass only       |
| `CI=1 npm test`, `export CI=1 && npm test`, `npm test > out.log`                      | nothing           |
| `npm test; echo done`, `npm test \| head`, `npm test &`, `npm run lint \|\| npm test` | nothing           |

- **[`checkMatch`](configuration.md#options) can add a command of your own**, such as `CI=1 npm test` or a wrapper script, but none that itself holds a `;`, a pipe or an `&`. What stands around it then counts as in the table.
- **The second to the fourth row need bash, zsh or ksh as your `SHELL`.** With another one, only the first row counts, and OMH runs the check again.
- **A pass counts only if no other work in OpenCode changed files meanwhile.** Otherwise OMH runs the check once more. It [can't see an edit made elsewhere](known-limits.md#what-the-check-can-miss).
- **It stays counted in the session**, so a later task on the same files needs no new run.

[Receipts](../explanation/receipts.md) says why.

### When a stop runs nothing

- **Nothing changed**, or the check already failed on these files.
- **Something is still pending**: a question, a subagent at work or a `/goal`. [When a stop counts](../explanation/quest-graph.md#when-a-stop-counts) has the list.
- **The agent's own run is in the background.** OMH waits for it, if it would count in the foreground. Once the task has had a review, it waits only while the agent fixes what the last one refused.
- **A remote already has the commit**, such as after "pull main", going by your last fetch. OMH still runs the check when a file that changed in the task is uncommitted, or when the task may have [work that went out unseen](known-limits.md#what-the-check-can-miss).
- **You chose Stop here, or the agent has gone on by itself too often**: `fix.maxRounds` times after a pass or a push, with no prompt or **Keep fixing** from you. OMH then checks nothing at a stop until your next prompt. Each push still gets its check. The same goes for a session that has [moved to another folder](../how-to/use-a-worktree.md) after its task had ended.

**When you type while the check runs at a stop**, OMH ends that run, so that the agent answers you at once, and runs the check again at the next stop. A push still waits for its own run. A prompt to an agent other than the Conductor or the plan agent, such as `build`, ends nothing and waits.

## What it needs

- **It comes from a repo you trust.** Your permission rules can ask about it, but [the repo's own OpenCode config can lift them](../explanation/security.md#a-repo-that-you-dont-trust).
- **It needs no input.**
- **It ends within `checkTimeoutMs`**, and is best kept under 10 minutes. Past that, OpenCode moves the Conductor's own run to the background from 2.6 on, where it counts for nothing, and OMH runs the check again after it.
- **It ends by itself.** While the agent has a run in the background that never does, as in watch mode, OMH can leave each stop unchecked, and doesn't say so. It still judges each push.
- **It can be ended at any time**: when you type or interrupt, and past `checkTimeoutMs`. OMH sends it `SIGTERM`, and kills what is left 2 seconds later. So a check that takes a lock lets go of it in a trap, or takes one that the system frees, as `flock` does.
- **It can run twice at once**, when the agent pushes while its own run still goes. A check that needs a fixed port can then fail.
- **It leaves nothing running.** When OMH's run ends, what it started in the background is killed with it.
- **What it writes has to be ignored by git**, so name it in `.gitignore`. A commit that leaves out a report that the check wrote is [refused or a question](../explanation/ship-guard.md#the-order-of-the-rules).
- **It works in a plain `sh`**, which is `dash` on some systems: write `. venv/bin/activate`, not `source`.

## Its environment

OMH's run gets the environment of the Conductor's latest shell command in the folder that the session is in. OpenCode's TUI gives each session the environment of the terminal you started it in. So the check sees the tools that you activated there, such as a Python virtual environment, even when the OpenCode server was started elsewhere.

Before the session's first shell command in a folder, as right after [it moves](../how-to/use-a-worktree.md) or after OpenCode restarts, OMH has only the server's environment, with [the variables that OpenCode sets on every command](host-facts.md#a-shell-commands-environment).

## Its permission

**OMH's run needs the permission that the Conductor needs for the same command.** With no rule of yours, OpenCode allows every shell command, and the check starts with no prompt.

| Your rule                | What happens                                                                                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| allows it                | the check runs                                                                                                                                                         |
| asks                     | OpenCode shows its prompt, and the check waits for your answer. **Always** holds for OMH's later runs too. `opencode run` without `--auto` answers no.                 |
| denies it, or you say no | the check doesn't run. The stop ends unverified, and at a push OMH asks you whether to push unverified. `opencode run` can't ask, so nothing is pushed and it exits 1. |

OMH asks for each command of a check joined by `&&`, but not for a `cd`. It also asks for what OpenCode passes over:

- **An `export`**, as in `export CI=1 && npm test`. Written as `CI=1 npm test`, that is one command.
- **The whole line, as `/bin/sh -c <the check>`**, when it can hide a command from your rules: a `$(…)`, backticks, a variable, a redirect, a `{…}` outside quotes, a subshell or a heredoc. A rule that denies a single command may not see it in such a line, so put the check in a script, and allow that.

OMH asks for `shell` alone. A check that enters a folder outside the project starts with no question about that folder, and your rules don't see what a script starts.

### What OMH adds to the agent's line

- **`set -o pipefail`**, before a line that counts but holds more than the check, such as a pipe into `tail`, and before a push piped into `tail`. A `cd` to the root, `2>&1` and `>/dev/null` need none. OpenCode judges it by your rules, so [allow it beside the check](../how-to/set-the-check.md#allow-it-where-your-rules-restrict-shell-commands).
- **One `&&`** between the check and the git commands after it, such as `git status`. They then don't run after a check that failed.
