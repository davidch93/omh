# Known limits

What OMH can't see or doesn't do. [Security](../explanation/security.md#what-it-doesnt-protect-you-from) has the ones that matter when you don't trust a repo.

## Who is gated

- **Only the Conductor.** Work by another agent, such as `build`, passes no check and no guard. In a git repo the Conductor is the default agent, unless `default_agent` in OpenCode's config names another. But `opencode --prompt` can start on `build`, in a new worktree above all: [load the folder first](../how-to/use-a-worktree.md#let-one-agent-lead-several-sessions).
- **Only the Conductor pushes.** A subagent that it starts can edit and commit, but OMH refuses its push. Its commit goes out with the Conductor's push, checked and reviewed as one change. This goes by the agent that the main session runs at that moment: once you switch it to `build`, OMH refuses no push there.
- **Neither the Conductor nor its subagents** can use OpenCode's own tools to schedule an automation, or to start or prompt another session, since that work can pass by every check and guard. The same goes for a script's request to OpenCode's own API, which can also set a project's setup script. There, OMH refuses all that changes a session or a project, so also a new title or name.
- **With `opencode` in a shell or a terminal, any agent can start or prompt another session.** OMH then goes by the agent which that session runs, and takes what is typed there for yours, [an answer to its question too](../how-to/use-a-worktree.md#let-one-agent-lead-several-sessions).
- **The Conductor doesn't start `general`**, OpenCode's own subagent that edits. It can start any other. To keep one from it, add this to `agents.conductor.permissions`: `{ "action": "subagent", "resource": "my-agent", "effect": "deny" }`.
- **Outside a git repo, OMH does nothing.**

## What the guard can't see

The guard reads the Conductor's shell commands. `git push`, `gh pr create`, `glab mr create` and your [`ship.patterns`](configuration.md#options) count as a push. What it misses:

- **A push by another tool**, such as a GitHub MCP server that commits files or opens a pull request.
- **A command under another name**: `gh pr new`, `gh pr -R owner/repo create`, an alias of git's or git's full path. Name what you use in `ship.patterns`. OMH then judges the commit that is checked out, whatever branch the command names.
- **What a command starts.** It can't see a push inside a shell script, a variable, a `$(…)` or quotes, as in `bash -c 'git push'`. It judges `env -C DIR git push` and `pushd DIR && git push` in the line's folder, not in `DIR`. And it takes `echo git push` for a push.
- **What git's own config adds** to a plain `git push`, through `push.default` or `remote.<name>.push`.
- **A commit made while a push goes out.** OpenCode runs the commands that the agent sends together side by side. OMH refuses a push sent after a commit that still runs, but not one sent just before it, and it refuses only once for a commit left running in the background. The new commit can then go out unchecked.
- **A branch or tag that moves while `HEAD` stays**, as with `git tag -f` in the same command, or while OMH asks you about the push. It is checked where it was.

**One commit a push.** OMH checks the commit that is checked out, so it refuses a push that sends another one, or all of them, as with `--tags`. It also refuses a name that git can't read before the command runs, such as a tag made in the same command or `"$BRANCH"`. A tag on the checked-out commit can go out, by its name.

## What the check can miss

- **One folder at a time**, the one the session is in. A check run in another folder, or in a subfolder, doesn't count. A push from another folder goes out unchecked if you say yes, so [move the session](../how-to/use-a-worktree.md).
- **Work that went out unseen**, as with `gt submit`. A remote then has the commit, and OMH can take it for the work of others. At the next stop, it still checks the commit when the agent used its edit tools in the same task, or when OMH had checked its work there before. It doesn't:
  - when only shell commands or a subagent changed the files
  - when the task had ended, or an earlier push did go through OMH
  - when you ask, in a new prompt after the work has passed, for a push that rebases it
- **An edit that OMH can't see while the check runs**: yours in an editor, one by another program, one by a command started with `&`, or one by a session opened in another folder of the repo. It can count as checked. When a tool call, a subagent or another session in the same folder changes a file, the pass doesn't count, and OMH runs the check again.
- **A subagent's work at the same time.** It edits the same files, and a commit that it makes just as a push starts can go out unchecked. The Conductor is told to let its subagents finish first, which is a request and not a lock.
- **A file you always keep uncommitted brings a question at each new commit's push**, which names the file. If it is untracked, name it in `.git/info/exclude`. Do so above all for one that a dev server keeps writing, such as its log: until then, no run of the check beside the server gives a result for the push.
- **With something in the project that git can't add, OMH can check nothing.** That is a file that your account can't read, or a folder where `git init` ran and nothing is committed yet. OMH can't tell then which files a run of the check has read, so no run counts. If it was there from the session's first prompt on, each push is the question "OMH has no quest in this session". If it came later, OMH refuses the push once with git's reason, so that the agent can fix it, and asks you when the same commit is pushed again. An untracked file or folder can go in `.git/info/exclude`, and the next push is checked again.

## Scripts

**A script has nobody to answer a question.** `opencode run` closes any question from OMH, and exits 1. Its error ends in what OMH asked about:

| The error ends in                        | What happened                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------------ |
| `OMH: a push needs your answer`          | the push is refused                                                            |
| `OMH: a push needs this project's check` | the push is refused: name the check in `AGENTS.md`, or answer in the TUI first |
| `OMH: the check still fails`             | the task ended with a failing check                                            |

With no `--agent`, it runs the default agent, so the Conductor. Name another one for a script that is to run without OMH's checks.

**A script doesn't hear that OMH is untested on its OpenCode**: `opencode run` prints no notice of OMH's. To be sure, keep OpenCode at [a release that OMH is tested on](#where-it-is-tested).

## Agents that OMH changes

- **An agent of your own called `critic` becomes OMH's.** With the Critic on, OpenCode no longer lists yours, it can only read, and its prompt goes into each review. Rename it, or turn the Critic off.
- **`explore` changes under every agent**, `build` too, since Scouts are that agent. Its shell runs only commands that read, such as `rg`, `git log` and `gh issue view`, whatever your config allows. It takes no redirect, variable or `$(…)`, and no `find` that starts at `/` or `~` itself. For a path outside your project it asks OpenCode's `external_directory` permission, as its `read` does. Where that rule says `ask` and you allow it once, a line that also changes folder can ask twice.
- **Scouts can't use MCP tools**, though the Conductor can. The same goes for a tool that another plugin adds, unless the plugin registers it under a permission that a Scout has, such as `read`. Up to OpenCode 2.6, they run no script (`execute`) unless `experimental.full_codemode` is on. From 2.7, they do, since only a script opens a web page there. In one, they may do only what they may outside it, and send nothing to a web page.

## What the Critic costs

- **OpenCode's own amounts leave the Critic out**: the `$` in its terminal UI, and `opencode stats`. OMH shows [what the Critic spent in the session](critic.md#what-it-costs) next to that `$`. It can add nothing to `opencode stats`.
- **Only the terminal UI shows it.** In the web app, or after `opencode run`, sum up [the trace](files.md#reading-the-trace).

## Where it is tested

**On an OpenCode release newer than those OMH was tested on, a push may go out unchecked.** The release may have changed a hook that a guard needs, or given agents a new way to push. OMH loads there all the same, since without it nothing is checked, and says so once in each session, at your first prompt to the Conductor. It can say so again after OpenCode restarts or loads its config again, or when the session moves to another folder. On a release before 2.5.1, on another major version, or on a build with no release number, OMH doesn't load. [The README](../../README.md#when-omh-isnt-running) names the releases that it is tested on.

OMH is tested in OpenCode's terminal UI. On OpenCode 2.5.1, the web app doesn't show a question from OMH, so a push that needs your answer waits until you stop the run. From 2.6 on, it does. The desktop app is untested.
