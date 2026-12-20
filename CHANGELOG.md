# Changelog

Versions follow [Semantic Versioning](https://semver.org). Before 1.0, a minor version may change options or files.

## 0.1.6

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.1.5. No option changed. To upgrade, change the version in the `plugins` entry of your OpenCode config.

- **A push that sends another branch or tag is refused.** OMH checks the commit that is checked out. Earlier versions judged only that one, so `git push origin main other` also sent `other`, with no check, no review and no question. That happened once in a real task. Now the Conductor is told to check out each branch and push it alone. The same goes for `--all`, `--tags` and `--mirror`, and for a tag made in the same command as its push. A tag on the checked-out commit can still go out with it.
- **A commit and its push in one command are always refused**, so the Conductor pushes in a second one. In a project with no check, earlier versions asked you about a commit that did not exist yet.
- **With the Critic on, it reads a push before OMH asks you about it.** Earlier versions asked at once, over a failed check, no check or a file you keep uncommitted, and your yes sent the change out unread. The question now says what the review found. A push from another worktree still gets no review.
- **Minor defects wait for you.** The Conductor is told to report them, and to fix none unless you ask. And the Critic no longer takes the push, or a pull request that comes after it, for work left undone.
- **A Scout is held to its rules in more places.** On OpenCode 2.6 with `experimental.full_codemode` on, its script could start a session that pushed unchecked. A tool from another plugin that asks for no permission is now refused to a Scout, even where your config allows it. And a session's own permissions, which an app such as OpenCode's desktop one can set, no longer lift OMH's rules.

## 0.1.5

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.1.4. No option changed. To upgrade, change the version in the `plugins` entry of your OpenCode config.

- **A push behind another command is held like any other.** Earlier versions read only a command's first words, so `env -u VAR git push` or `timeout 60 git push` went out with no check, no review and no question. That happened once in a real task, right after OMH had refused the push. `gh pr create`, `glab mr create` and a `ship.patterns` entry of two words or more are now found the same way.
- **So is a commit.** In `uv run git commit … && git push`, earlier versions judged the commit before the new one, and the new one could go out unchecked. Now the Conductor is told to commit first and push in a separate command.
- **`echo git push` now counts as a push.** OMH can refuse it, and once it runs, the task can end as shipped with nothing pushed.
- **Some pushes still can't be seen**, such as `bash -c 'git push'` or one inside a script. [The known limits](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#known-limits) list them.

## 0.1.4

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.1.3. No option changed. To upgrade, change the version in the `plugins` entry of your OpenCode config.

- **A push sent beside a commit that still runs is refused.** OpenCode runs the commands that an agent sends together side by side. When the Conductor sent `git commit` and `git push` that way, earlier versions could judge the commit before the new one. If that one had passed, the new commit went out with no check and no question. Now the Conductor is told to push again once the commit has finished, and OMH judges the new commit. The same goes for `gh pr create`, and for a push beside another command that moves `HEAD`, such as `git pull`.
- **Two cases stay open**: a push sent just before the commit, and a commit left running in the background. [The known limits](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#known-limits) describe both.

## 0.1.3

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.1.2. To upgrade, change the version in the `plugins` entry of your OpenCode config.

- **A second agent, the Critic, can review a change before its first push.** It is off by default: set `flags.critic` to `true`, and `critic.model` to a strong model. It reads a change of over 3 files or 100 lines, with your prompts and the GitHub issue or pull request they name. A blocking defect refuses the push, and the Conductor fixes it or tells you why not. [The configuration page](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#the-critic) says what it reads, how long it takes and what it can miss.
- **If your config already sets `flags.critic` to `true`, reviews start with this version.** v0.1.2 accepted that option, `critic.model`, `critic.timeoutMs`, `small.files` and `small.lines`, and did nothing with them.
- **A Scout refuses shell lines that got past its read-only rules.** In v0.1.2, `export GIT_EXTERNAL_DIFF=…; git diff`, `PATH=…; ls` or a `find` with its `-exec` split by quotes could run any program. A line with a variable, a `$(…)` or a loop is now refused.
- **A Scout can read a GitHub issue or pull request**, through your own `gh`. It can no longer run `find` over the whole disk or your home directory.

## 0.1.2

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.1.1. No option changed. To upgrade, change the version in the `plugins` entry of your OpenCode config.

- **A check that ran in another folder no longer counts.** v0.1.1 could take a `cd` into a path that the shell expands, such as `cd ~/..` or `cd "$DIR/.."`, for one into your repo. If the check passed there, a push could go out with no question.
- **OMH repeats the check less often.** It now counts the Conductor's own run when `git status`, `diff`, `log`, `show`, `add` or `commit` follows on the same line, when the line starts with `set -o pipefail`, and after a `cd` into the repo's root that ends in `;` or a new line.
- **After a check that fails, the git commands that follow it on such a line don't run**, a `git commit` included. After one that passes, they run as typed.
- **"Stop here" reaches the Conductor.** In v0.1.1, its last reply could say that it was still waiting for the check.

## 0.1.1

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6. On 2.6, v0.1.0 does not load. To upgrade, change the version in the `plugins` entry of your OpenCode config.

- **OpenCode 2.6**: OMH loads on it, and does there what it does on 2.5.
- **OMH's questions show in the terminal.** In v0.1.0, "Still red" and "Push anyway?" never appeared in an open session, while OMH waited for your answer. OpenCode drops such a question when a plugin asks it, on 2.5 and 2.6 alike ([opencode#68534](https://github.com/anomalyco/opencode/issues/68534)), so OMH now has the terminal read it again.
- **The Conductor can't start or prompt another session.** OpenCode 2.6 lets an agent's script do both without asking you, and OMH checks nothing in a session on another agent, not even a push.
- **A Scout runs no script**, on 2.5 either. In a project that allows every tool it could, and on 2.6 such a script can start a session that pushes.
- **On OpenCode 2.6, a check that takes over 10 minutes runs twice**, however high `checkTimeoutMs` is. OpenCode then moves the Conductor's own run to the background, so OMH runs the check itself at the stop, and the two can overlap.

## 0.1.0

The first release, for OpenCode 2.5.1 and later 2.5 releases.

- **The Conductor**: a primary agent that does the work with OpenCode's own tools, and is the only one that edits.
- **Scouts**: OpenCode's `explore` agent, made read-only, with a model of its own if you set one.
- **The check at each stop**: OMH counts the Conductor's own passing run of your project's check, and runs it only when there is none for the files as they are. A failing check goes back to the Conductor for up to three rounds, then OMH asks you.
- **The ship guard**: a push or a pull request by the Conductor goes out only if the check passed on that commit, or you said yes.
- **The trace**: every quest is recorded in the repo's git directory, and nothing is committed to the project.

Some options are accepted and do nothing yet. [The configuration page](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#options-that-do-nothing-yet) lists them, and [the known limits](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#known-limits).
