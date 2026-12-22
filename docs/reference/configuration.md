# Configuration

OMH reads its options from its entry in OpenCode's `plugins` list:

```json
{
  "plugins": [
    {
      "package": "github:davidch93/omh#v0.1.7",
      "options": { "scout": { "model": "provider/small-model" }, "fix": { "maxRounds": 2 } }
    }
  ]
}
```

Put the entry in the global `~/.config/opencode/opencode.json`, not in the project's: an entry left uncommitted in a project can be published by the agent's `git add -A`, or bring a question at a push.

Every option may be left out, and an object given in part keeps the defaults of the keys it leaves out. With a key OMH does not know, or a wrong value, it does not load, and [nothing is checked](../../README.md#when-omh-isnt-running). OpenCode's footer then says that a plugin failed, and `/plugins` shows which key is wrong.

`none` below means that the option has no default. A dotted name is a nested key, so `fix.maxRounds` is `{ "fix": { "maxRounds": 3 } }`.

## Options

| Option               | Default  | What it does                                                                                                                                                                                                  |
| -------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check`              | none     | The project's check command. Left out, OMH [finds it in `AGENTS.md`](#the-check), which is the better place for it.                                                                                           |
| `checkMatch`         | none     | A regular expression for other commands that count as a run of the check, such as a wrapper script. It must match the whole command, and no command with a `\|`, `;`, `&`, backtick, `$(` or `sh -c` matches. |
| `checkTimeoutMs`     | `600000` | How long a run of the check may take, in milliseconds. Past it, the run counts as failed.                                                                                                                     |
| `fix.maxRounds`      | `3`      | How many times a failing check goes back to the Conductor before OMH asks you. A failure that repeats unchanged asks sooner.                                                                                  |
| `scout.model`        | none     | The model for Scouts, as `provider/model`. Left out, it is the Conductor's. See [Models](#models).                                                                                                            |
| `flags.critic`       | `false`  | Has the Critic [review a change](#the-critic) before a quest's first push, and once more after a refusal.                                                                                                     |
| `critic.model`       | none     | The Critic's model, as `provider/model`. See [Models](#models).                                                                                                                                               |
| `critic.timeoutMs`   | `360000` | How long a review may take, in milliseconds. Past it, the check alone decides the push.                                                                                                                       |
| `review.maxPerQuest` | `2`      | The most reviews a quest gets. With `1`, the commit after a refusal goes out on the check alone.                                                                                                              |
| `small.files`        | `3`      | The most files a change may have and still go out with no review.                                                                                                                                             |
| `small.lines`        | `100`    | The same in lines, the added and the deleted ones together.                                                                                                                                                   |
| `ship.patterns`      | `[]`     | More commands that ship, such as `npm publish`, held to the same rule as `git push`, `gh pr create` and `glab mr create`. A single word, such as `./deploy.sh`, counts only as a command's first.             |
| `flags.budget`       | `true`   | Adds up each quest's tokens and cost for the totals in the [trace](files.md). It sets no limit yet.                                                                                                           |
| `flags.escalate`     | `false`  | **Leave it off.** It sends a spent fix loop to the Critic for a diagnosis, which is not built yet, so the quest would stop there with no question (#22).                                                      |

### Options that do nothing yet

OMH accepts these so that a config keeps working when their feature lands.

| Option                 | Default   | Waits for                                  |
| ---------------------- | --------- | ------------------------------------------ |
| `riskPaths`            | `[]`      | more rules for when to review (#17)        |
| `guards.testGlobs`     | `[]`      | a look at weakened tests (#18)             |
| `guards.gateFiles`     | `[]`      | a look at weakened tests (#18)             |
| `nudge.files`          | `8`       | the hint to plan a wide change first (#17) |
| `nudge.dirs`           | `2`       | the hint to plan a wide change first (#17) |
| `plan.maxStopsPerStep` | `3`       | plans (#30)                                |
| `flags.mask`           | `true`    | masking of old tool output (#24)           |
| `mask.minChars`        | `2000`    | masking of old tool output (#24)           |
| `mask.minAgeTurns`     | `10`      | masking of old tool output (#24)           |
| `mask.batchTurns`      | `20`      | masking of old tool output (#24)           |
| `flags.card`           | `true`    | the quest card (#25)                       |
| `budget.tokens`        | `2000000` | budget limits (#26)                        |
| `budget.usd`           | `20`      | budget limits (#26)                        |
| `budget.minutes`       | `120`     | budget limits (#26)                        |

### Turn a flag off

Set it to `false`. The other flags keep their defaults:

```json
{ "options": { "flags": { "budget": false } } }
```

## The check

The check is the one command that says whether the project's work is good. OMH's guarantee is only as good as this command.

### Name it in `AGENTS.md`

Give it a `## Checks` section with one command, in a shell block:

````md
## Checks

```sh
npm run check
```
````

This section wins over every other one. Name one command that runs all of what CI runs. **A section that gives several commands names no check**: OMH can't tell which of them say that the work is good, and runs none. That holds for a list in one block and for two blocks.

- **To run them all**, join them with `&&`, as in `cd web && npm run lint && npm test`. Over several lines, end each but the last in `&&`. Or put them behind one command, such as a script or `pre-commit run --all-files`.
- **To mention another command**, such as one that fixes the format, put it in the text: beside a shell block, OMH doesn't read that.

OMH doesn't judge the one command you name: `npm ci` alone passes and proves nothing.

After the first quest, the line `OMH ✓ <command> passed` shows which command OMH took.

### Where else OMH looks

With no command under a heading named Checks or Check, OMH reads the sections headed Validation or Testing, then does the same in `CLAUDE.md`. In a section, the shell blocks come first. With none, it is the inline code, if the first reads as a command of two words or more. The search ends at the first section that gives a command, even when it gives several, and so no check.

Under any other heading, such as Tests or Build and test, it finds nothing. The work is then unverified: the notice at the stop says so, and each push is a question.

### As an option

The `check` option wins over both files. Use it only where you can't edit `AGENTS.md`:

- In the global config it applies to every repo, whatever its own check is.
- An entry for OMH in a project's own config replaces the global entry's options whole, so it has to repeat the others, such as `scout.model`. It must name the same version: with another one, the global entry loads and the project's is refused as a duplicate.

### Write it alone

Whether it comes from a file or the option, write the check as one command, alone, as in `npm test`. OMH runs it through `sh` with no `pipefail`, and records the line's exit code as the check's, so nothing on the line may change it.

- **OMH drops** a trailing `2>&1` or `>/dev/null`, and one pipe into `tail` with at most a count, such as `| tail -50`, and runs what is left. The agent's own run of the line as written still counts.
- **Any other form that can hide the check's exit code reads as no check**: commands joined by anything but `&&`, as in `npm test; echo done`, `npm test || true` or a line break, a pipe into anything else, an `&` at the end, or `&>`, which `sh` on Debian and Ubuntu reads as `&`. So does a line that runs no command, such as `CI=1` alone, on which `sh` exits 0. The work is then unverified, as with no check, and the notice at the stop and the question at a push say what to write.
- **Inside quotes, `$(…)` or backticks** none of these counts, so `npm test -- $(git diff --name-only | grep ts)` runs as written.

### How OMH runs it

When the Conductor has run the check itself on the same files, OMH counts that run. It runs the check itself when there is no such pass at a stop or a push, through `sh` and **without its permission prompt**. So the check:

- must come from a repo you trust
- must need no input
- must end within `checkTimeoutMs`, and is best kept under 10 minutes: past that, OpenCode 2.6 moves the Conductor's own run to the background, where it counts for nothing, and OMH runs the check again at the stop
- may run twice at once, when the agent sends the check and the push together, or when its own run was moved to the background, so one that needs a fixed port can fail

OMH's run gets the environment of the Conductor's latest shell command. OpenCode's TUI gives each session it opens the environment of the terminal you started it in, so the check sees the tools you activated there, such as a Python virtual environment or a Java version, even when the OpenCode server was started elsewhere. Before the Conductor's first shell command OMH has only the server's environment, with the variables OpenCode's shell sets on every command: from OpenCode 2.6.4 those include `TERM=dumb`, `NO_COLOR=1`, `PAGER=cat` and `GIT_EDITOR=false`.

### In a project that restricts shell commands

OMH puts `set -o pipefail` before a line of the Conductor's that runs the check, unless the check is alone on it, and before a push piped into `tail`. It adds no other command: when git commands such as `git status` follow the check, OMH only joins them to it with one `&&`, so they don't run after a check that failed, and run as typed after one that passed. OpenCode judges `set -o pipefail` by your rules. If your config asks about shell commands by default, or denies them, allow it beside the check. The last rule that matches wins, so it goes after the default:

```json
{
  "permissions": [
    { "action": "shell", "resource": "*", "effect": "ask" },
    { "action": "shell", "resource": "npm run check *", "effect": "allow" },
    { "action": "shell", "resource": "tail *", "effect": "allow" },
    { "action": "shell", "resource": "set -o pipefail", "effect": "allow" }
  ]
}
```

Without the last rule such a line is asked about or denied, and `opencode run` without `--auto` rejects it.

## The Critic

A check finds what your tests look for. With `flags.critic` on, OMH also has a second agent, the Critic, read a change before a quest's first push. It gets your prompts and the diff, and can only read. OMH doesn't give it the Conductor's messages, but it can read the Conductor's commit messages and its PR. The push waits for it. When OMH has to run the check too, the two run side by side.

```json
{ "options": { "flags": { "critic": true }, "critic": { "model": "provider/strong-model" } } }
```

- **A quest gets a review at its first push** of a change over `small.files` files or `small.lines` lines. A quest that changed nothing gets none.
- **The review comes before a question.** When OMH has to ask you about a push, as in a project with no check, the Critic reads the change first, and the question says what came of it. A push from another worktree gets no review, so there your yes sends it out unread.
- **It opens the issue or PR your prompt names**, with your own `gh`. Without `gh`, or for a task kept elsewhere, paste the text into the prompt: the Critic can't judge a change against a task it can't read.
- **The change is what the push would publish**: every commit that no remote has yet, going by your last fetch. So it can hold your own commits and the work of earlier quests, but nothing that others merged, and no uncommitted file. After a rebase, or an amended commit that was already pushed, it is the whole branch again.
- **A blocking defect refuses the push.** The Conductor fixes it, or tells you why not. When it pushes the same commit again, OMH asks you.
- **The commit after a refusal is reviewed too**, however small the fix. The Critic checks first that each defect is closed. It can refuse that commit as well. The one after it goes out on the check alone, and the Conductor is told to say that nothing reviewed it. Once you have said yes to a refused commit, the quest gets no other review, even if that push then fails.
- **Minor defects don't hold the push, and you decide on them.** Whether the push goes out or a blocking defect refuses it, the Conductor is told to report them and to fix none unless you ask. A line from OMH gives their number, so you can tell if the Conductor leaves them out. The Critic is asked for 5 at most, the worst first, so a list of 5 may not be all of them.
- **A review that fails or runs out of time doesn't hold it either.** A line says that none came back, and the quest gets no other.

On a strong model, a review of a small change takes about 10 to 45 seconds. On real work it has taken 1 to 5.5 minutes. The limit is 6, so raise `critic.timeoutMs` if yours run out of time.

The Critic can be wrong, and it can miss things: a push that it let through is checked, not proven right.

## Models

- **Conductor**: your OpenCode model, or the one set in `agents.conductor.model` in OpenCode's config.
- **Scouts**: `scout.model`. They only read and report, so a small, fast model is enough. Scouts are OpenCode's own `explore` agent, so this applies wherever `explore` runs, and a model set in `agents.explore` in OpenCode's config wins over it.
- **The Critic**: `critic.model`. Left out, it is your OpenCode model. Use a strong one: on six past changes with a known defect, a strong model found all six, and a small, fast one found one.

## Known limits

- **Only the Conductor is gated.** Work by another agent, such as `build`, passes no check and no guard.
- **The guard reads the command, not what it starts.** It can't see a push inside a shell script, a variable, a `$(…)` or quotes, as in `bash -c 'git push'`, or one by git's full path, as in `/usr/bin/git push`. It judges `env -C DIR git push` in the line's folder, not in `DIR`. And it takes `echo git push` for a push.
- **A push can still outrun a commit.** OpenCode runs the commands that the agent sends together side by side. OMH refuses a push sent after a commit that still runs, but not one sent just before it. And it refuses only once for a commit left running in the background. The new commit can then go out unchecked.
- **One commit a push.** OMH checks the commit that is checked out, so it refuses a push that sends another one, by the name of a branch or tag, or by sending all of them, as with `--tags`. A tag on the checked-out commit can go out with it. It reads the names before the command runs, so it also refuses a tag or branch made in the same command, and a name that only the shell knows, as in `git push origin "$BRANCH"`. One that the command moves, as with `git tag -f`, is checked where it was. OMH doesn't read what git's own config adds to a plain `git push`, through `push.default` or `remote.<name>.push`.
- **Outside a git repo OMH does nothing.**
- **One work tree per session.** OMH watches the one OpenCode was opened in. In another it counts no check run, and each push is a question, so open OpenCode in the worktree you want checked.
- **The Conductor starts no subagent but Scouts**, so neither `general` nor one of your own. It can't schedule an automation, or start or prompt another session, either: no check or guard sees what is done there.
- **OMH changes `explore` under every agent**, `build` too, since Scouts are that agent. Its shell runs only commands that read, such as `rg`, `git log` and `gh issue view`, with no redirect, variable or `$(…)` and no `find` over the whole disk or home directory, whatever your config allows.
- **OMH is tested in OpenCode's terminal UI.** In its desktop or web app, a question from OMH may not show ([opencode#68534](https://github.com/anomalyco/opencode/issues/68534)).
- **Scouts can't use MCP tools yet**, though the Conductor can (#55). The same goes for a tool that another plugin adds, even where your config allows it on `explore`, unless the plugin registers it under a permission that a Scout has, such as `read`. Nor can they run a script (`execute`), even in a project that allows every tool. With OpenCode's `experimental.full_codemode` on they can, and there they may do only what they may outside one.
- **A file you always keep uncommitted brings a question at each new commit's push.** If it is untracked, name it in `.git/info/exclude` to end that.
