# Configuration

OMH reads its options from its entry in OpenCode's `plugins` list:

```json
{
  "plugins": [
    {
      "package": "github:davidch93/omh#stable",
      "options": { "scout": { "model": "provider/small-model" }, "fix": { "maxRounds": 2 } }
    }
  ]
}
```

Put the entry in the global `~/.config/opencode/opencode.json`, not in the project's: an entry left uncommitted in a project can be published by the agent's `git add -A`, or bring a question at a push.

Every option may be left out, and an object given in part keeps the defaults of the keys it leaves out. With a key OMH does not know, or a wrong value, it does not load, and [nothing is checked](../../README.md#when-omh-isnt-running). OpenCode's footer then says that a plugin failed, and `/plugins` shows which key is wrong. An option that an earlier version had, such as `small`, is ignored.

`none` below means that the option has no default. A dotted name is a nested key, so `fix.maxRounds` is `{ "fix": { "maxRounds": 3 } }`.

## Options

| Option               | Default  | What it does                                                                                                                                                                                                  |
| -------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check`              | none     | The project's check command. Left out, OMH goes by [the one in `AGENTS.md`, or by your answer](#the-check), and most projects need no more.                                                                   |
| `checkMatch`         | none     | A regular expression for other commands that count as a run of the check, such as a wrapper script. It must match the whole command, and no command with a `\|`, `;`, `&`, backtick, `$(` or `sh -c` matches. |
| `checkTimeoutMs`     | `600000` | How long a run of the check may take, in milliseconds. Past it, the run counts as failed.                                                                                                                     |
| `fix.maxRounds`      | `3`      | How many times a failing check goes back to the Conductor before OMH asks you. A failure that repeats unchanged asks sooner.                                                                                  |
| `scout.model`        | none     | The model for Scouts, as `provider/model`. Left out, it is the Conductor's. See [Models](#models).                                                                                                            |
| `flags.critic`       | `true`   | Has the Critic [review a change](#the-critic) before a quest's first push, and once more after a refusal. With `false`, the check alone decides.                                                              |
| `critic.model`       | none     | The Critic's model, as `provider/model`. Left out, it is the Conductor's. See [Models](#models).                                                                                                              |
| `critic.timeoutMs`   | `900000` | How long a review may take, in milliseconds. Past it, the check alone decides the push.                                                                                                                       |
| `review.maxPerQuest` | `2`      | The most reviews a quest gets. With `1`, the commit after a refusal goes out on the check alone.                                                                                                              |
| `ship.patterns`      | `[]`     | More commands that ship, such as `npm publish`, held to the same rule as `git push`, `gh pr create` and `glab mr create`. A single word, such as `./deploy.sh`, counts only as a command's first.             |

## The check

The check is the one command that says whether the project's work is good. OMH's guarantee is only as good as this command. OMH takes the first of these that it finds:

1. the [`check` option](#as-an-option)
2. the command that the project's [`AGENTS.md`](#name-it-in-agentsmd) or `CLAUDE.md` names
3. [your answer](#answer-omhs-question), kept from when OMH asked

### Answer OMH's question

Where nothing names a check, a push has OMH ask you: **Which command checks this project?** In OpenCode's web app you type the answer in the chat box, so while the question is open, what you send there is your answer and not a message to the agent.

- **Type the command**, one that runs all of what CI runs. When `AGENTS.md` gives several, OMH offers up to three of them to pick from. To run more than one, type them joined by `&&`. OMH runs the command before the push, and at each stop and push from then on, always at the repo's root: for a package's own check, type `cd packages/app && npm test`.
- **Push this once without a check**: the commit goes out, unless the Critic's review blocks it. The next one asks again. This is what a bare Enter picks in the TUI.
- **No check in this project**: this push and later ones go out with no check, on [the Critic's review](#the-critic) alone, and OMH asks no more. A push from [a folder that the session isn't in](#work-in-a-git-worktree) still needs your yes.
- **Don't push**: nothing goes out, and the next push asks again.

OMH keeps your command, or that there is none, for the whole repo: for later sessions, and in every worktree. It is in [`omh/check.json`](files.md), in the repo's git directory, so it is in no commit and nobody else gets it.

**To change your answer**, delete that file, or have the agent do it, and OMH asks at the next push. Do so too if you mistyped the command: OMH can't tell that from a check that fails, so the failure tells the agent where your answer is. A check that you name in `AGENTS.md` later wins over your answer.

Until you have answered, nothing is checked at a stop. OMH doesn't ask there, and a line says so: `OMH ▸ no check yet: OMH asks at the next push`.

### Name it in `AGENTS.md`

This shares the check with everyone who works on the project, and with their agents. Give the file a `## Checks` section with one command, in a shell block:

````md
## Checks

```sh
npm run check
```
````

This section wins over every other one. Name one command that runs all of what CI runs. **A section that gives several commands names no check**: OMH can't tell which of them say that the work is good, so it goes by your answer, or asks. That holds for a list in one block and for two blocks.

- **To run them all**, join them with `&&`, as in `cd web && npm run lint && npm test`. Over several lines, end each but the last in `&&`. Or put them behind one command, such as a script or `pre-commit run --all-files`.
- **To mention another command**, such as one that fixes the format, put it in the text: beside a shell block, OMH doesn't read that.

OMH doesn't judge the one command you name, here or in your answer: `npm ci` alone passes and proves nothing.

After the first quest, the line `OMH ✓ <command> passed` shows which command OMH took.

### Where else OMH looks

With no command under a heading named Checks or Check, OMH reads the sections headed Validation or Testing, then does the same in `CLAUDE.md`. In a section, the shell blocks come first. With none, it is the inline code, if the first reads as a command of two words or more. The search ends at the first section that gives a command, even when it gives several, and so no check.

Under any other heading, such as Tests or Build and test, it finds nothing. It then goes by [your answer](#answer-omhs-question), or asks for one.

### As an option

The `check` option wins over both files and over your answer. For a repo whose `AGENTS.md` you can't edit, [answer OMH's question](#answer-omhs-question) instead, since the option reaches further:

- In the global config it applies to every repo, whatever its own check is.
- An entry for OMH in a project's own config replaces the global entry's options whole, so it has to repeat the others, such as `scout.model`. It must name the same version: with another one, the global entry loads and the project's is refused as a duplicate.

### Write it alone

Whether it comes from a file, the option or your answer, write the check as one command, alone, as in `npm test`. OMH runs it through `sh` with no `pipefail`, and records the line's exit code as the check's, so nothing on the line may change it.

- **OMH drops** a trailing `2>&1` or `>/dev/null`, and one pipe into `tail` with at most a count, such as `| tail -50`, and runs what is left. The agent's own run of the line as written still counts.
- **Any other form that can hide the check's exit code reads as no check**: commands joined by anything but `&&`, as in `npm test; echo done`, `npm test || true` or a line break, a pipe into anything else, an `&` at the end, or `&>`, which `sh` on Debian and Ubuntu reads as `&`. So does a line that checks nothing, such as `CI=1` alone, or a word like `continue` or `wait` that `sh` takes for a command of its own. When a file or the option names one, OMH goes by your answer, or asks, and the question says why. When you type one, OMH doesn't keep it: it says why, and asks once more.
- **Inside quotes, `$(…)` or backticks** none of these counts, so `npm test -- $(git diff --name-only | grep ts)` runs as written.

### How OMH runs it

When the Conductor has run the check itself on the same files, OMH counts that run. It runs the check itself when there is no such pass at a stop or a push, through `sh`. **That run needs the permission the Conductor needs for the same command**: where your rules allow it, it starts with no prompt, and [where they ask or deny](#in-a-project-that-restricts-shell-commands), OMH's run waits for you or doesn't start. So the check:

- must come from a repo you trust: your rules can ask about it, but [the repo's own OpenCode config can lift them](../explanation/security.md#a-repo-that-you-dont-trust)
- must need no input
- must end within `checkTimeoutMs`, and is best kept under 10 minutes: past that, OpenCode 2.6 moves the Conductor's own run to the background, where it counts for nothing, and OMH runs the check again after it
- may run twice at once, when the agent pushes while its own run still goes, so one that needs a fixed port can fail. At a stop, OMH waits for a run that the agent has in the background, but only for one that it would count in the foreground, such as `npm test | tail -20` or `npm test; git commit -am fix`, and not `npm test > out.log`, `CI=1 npm test` or `npm test; echo done`. Once the task has had [its review](#the-critic), it waits only when the review refused the commit
- doesn't run at a stop on a commit that a remote already has, such as after "pull main" or a switch to a merged branch, since nothing there is the agent's. OMH goes by your last fetch. It still runs when anything is uncommitted, when the agent has left a command running, such as a dev server, and when the agent has edited files in the same task, or OMH has already checked it, with no push that OMH has seen, even if the agent dropped that work
- must end by itself. While the agent has a run in the background that never does, as in watch mode or with a test that hangs, OMH can leave each stop unchecked, and doesn't say so. It still judges each push

OMH's run gets the environment of the Conductor's latest shell command in the folder that the session is in. OpenCode's TUI gives each session it opens the environment of the terminal you started it in, so the check sees the tools you activated there, such as a Python virtual environment or a Java version, even when the OpenCode server was started elsewhere. Before the Conductor's first shell command there, as right after [the session moves](#work-in-a-git-worktree), OMH has only the server's environment, with the variables OpenCode's shell sets on every command: from OpenCode 2.6.4 those include `TERM=dumb`, `NO_COLOR=1`, `PAGER=cat` and `GIT_EDITOR=false`.

### In a project that restricts shell commands

If your config asks about shell commands by default, or denies them, allow the check. OMH asks for its own run as OpenCode does for the Conductor's: for each command of a check joined by `&&`, but not for a `cd`. It also asks for what OpenCode passes over, such as the `export CI=1` in `export CI=1 && npm test`. Written as `CI=1 npm test`, that is one command. Without a rule that allows them all:

- **Where a rule asks**, OpenCode shows its prompt at the stop or before the push, and the check waits for your answer. **Always** holds for OMH's later runs too. `opencode run` without `--auto` answers no.
- **Where a rule denies, or you say no**, the check doesn't run. The stop ends unverified, with a line that names the command. At a push, OMH asks you whether to push unverified. `opencode run` can't ask you that, so nothing is pushed and it exits 1.
- **A check that is more than plain commands** can hide one from your rules: a `$(…)`, backticks, a variable, a redirect, a `{…}` outside quotes, a subshell or a heredoc. So OMH also asks for the whole line, as `/bin/sh -c <the check>`. A rule that denies a single command may not see it in such a line. Put the check in a script, and allow that.

**The Critic can't run what your rules deny either.** Where they deny shell commands by default, it can't open the issue you named, or run `git diff` for a change over 200 KB, which OMH doesn't send it. So allow the commands it reads with, such as `git diff *`, `git log *`, `gh issue view *` and `rg *`. A rule that asks doesn't stop it.

OMH asks for `shell` alone. A check that enters a folder outside the project starts with no question about that folder, which the Conductor's own run would get, and your rules see only the script or the line they allow, not what it starts.

OMH puts `set -o pipefail` before a line of the Conductor's that runs the check, unless the check is alone on it, and before a push piped into `tail`. It adds no other command: when git commands such as `git status` follow the check, OMH only joins them to it with one `&&`, so they don't run after a check that failed, and run as typed after one that passed. OpenCode judges `set -o pipefail` by your rules, so allow it beside the check. The last rule that matches wins, so it goes after the default:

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

A check finds what your tests look for. So OMH also has a second agent, the Critic, read each change before a quest's first push, whatever its size. It gets your prompts, your answers to the Conductor's questions and the diff, and can only read. OMH doesn't give it the Conductor's other messages, but it can read the Conductor's commit messages and its PR. The push waits for it. When OMH has to run the check too, the two run side by side.

A review spends tokens of [the model it runs on](#models). To go by the check alone, turn it off:

```json
{ "options": { "flags": { "critic": false } } }
```

- **A quest gets a review at its first push**, whoever made the commits: the Conductor, an earlier session or you. A push that publishes nothing new gets none, such as a tag on a commit that a remote has. When all you ask of a new session is to push what is there, the Critic doesn't know what the work is for, so name its issue in the prompt. A commit that the Critic has read and that never went out isn't read again in the same session, but another session does read it. What you push from your own terminal, OMH doesn't see.
- **The review comes before you are asked to let a push out**, as when the check fails, and the question says what came of it. Only [which command checks the project](#answer-omhs-question) is asked before the review, since no answer to that sends a commit out unread. A push from [a folder that the session isn't in](#work-in-a-git-worktree) gets no review, so there your yes sends it out unread.
- **It opens the issue or PR your prompt names**, with your own `gh`. Without `gh`, or for a task kept elsewhere, paste the text into the prompt: the Critic can't judge a change against a task it can't read.
- **It hears what you answer when the Conductor asks you something**, so a choice you made there counts like your prompt. After the first prompt, which it gets in full, come your latest 20 prompts and answers, up to 4,000 characters of each, in the order you gave them, so your last word counts. Each answer has its question and options with it. It also gets what you said earlier in the session since its last push, again the latest 20, since this push sends out that work too. What you answer the plan agent or OMH itself isn't among them, so repeat in a prompt what a review has to know.
- **It reads only inside your project, and your permission rules hold for it**: those for every agent, and any under `agents.critic`. One that you set under `agents.conductor` alone doesn't. A link in the project that leads out of it is followed, as OpenCode's own `read` does. What your rules deny, such as `read` on `*.pem`, it can't do either. OpenCode judges its shell apart from its `read`, so deny the command too, such as `cat *.pem`. Where a rule says `ask`, the Critic goes ahead without asking, since nobody could answer in its session: use `deny` for what it must not read. [A deny is no lock](../explanation/security.md#a-file-with-a-secret).
- **It may not `read` a `.env` file, or `cat` one**, and no rule lifts that. OpenCode's own names for one hold for `read`, so it is also refused on a file such as `jest.env.js`, and allowed on `.env.example`. That is no lock either: a search, for one, can still come across the file. [What gets through](../explanation/security.md#a-file-with-a-secret).
- **It gets your project's `AGENTS.md` with each review**, so what you want a review to look for can go anywhere in that file.
- **The change is what the push would publish**: every commit that no remote has yet, going by your last fetch. So it can hold your own commits and the work of earlier quests, but nothing that others merged, and no uncommitted file. After a rebase, or an amended commit that was already pushed, it is the whole branch again, and at a repo's first push it is the whole repo. In a clone of a single branch, which `git clone --depth` makes too, git doesn't record that another branch was pushed. So a later task reads that branch again.
- **A blocking defect refuses the push.** The Conductor fixes it, or tells you why not. When it pushes the same commit again, OMH asks you, also when you come back to it later in the session.
- **The commit after a refusal is reviewed too.** In the same quest, the Critic checks first that each defect is closed, and is told to leave out one that you have said to leave, in a prompt or in an answer to the Conductor. It can refuse that commit as well. The one after it goes out on the check alone, and the Conductor is told to say that nothing reviewed it. Once you have said yes to a commit that the same quest had refused, that quest gets no other review, even if the push then fails. **When you answer a refusal in a new prompt, name the defect that you leave, and not its number**: the review of the fix can get your words without the list.
- **Minor defects don't hold the push, and you decide on them.** Whether the push goes out or a blocking defect refuses it, the Conductor is told to report them and to fix none unless you ask. A line from OMH gives their number, so you can tell if the Conductor leaves them out. The Critic is asked for 5 at most, the worst first, so a list of 5 may not be all of them.
- **A review that fails or runs out of time doesn't hold it either.** A line says that none came back, and the quest gets no other.

At a model's default effort level, a review of a few lines takes less than a minute, and one of real work about 1 to 3. At `#high`, one strong model took 4 to 7 minutes on average for real work, and 13 at the longest. The limit is 15, so raise `critic.timeoutMs` if yours run out of time.

The Critic can be wrong, and it can miss things: a push that it let through is checked, not proven right.

## Models

Write a model as OpenCode's own config does: `provider/model`, or `provider/model#high` to set its effort level.

- **Conductor**: your OpenCode model, or the one set in `agents.conductor.model` in OpenCode's config.
- **Scouts**: `scout.model`. They only read and report, so a small, fast model is enough. Scouts are OpenCode's own `explore` agent, so this applies wherever `explore` runs, and a model set in `agents.explore` in OpenCode's config wins over it.
- **The Critic**: `critic.model`. Left out, it is the one set in `agents.critic.model` in OpenCode's config, else the model of the Conductor's last reply.

### Pick the Critic's model

**How good a review is depends on the model.** On six past changes in small repos, each with a known defect, a strong model found all six, and a small, fast one found one. On six commits of real work with seven known defects, that same strong model named none, and another strong one named four. So try yours on a commit whose defect you know.

**A higher effort level finds more, and takes longer.** On those six commits, the model that named four of the seven defects did so at its default level, and named two in another round. At `#high` it named five, then six, and its reviews took two to three times as long.

**To see which model each review ran on**, [read the trace](files.md#reading-the-trace).

**The Conductor's effort level isn't passed on.** With none in `critic.model` or `agents.critic.model`, a review runs at the model's default. **Don't give the Critic `#persistent`**: OpenCode then tells it to use a 24-hour budget, and OMH ends the review at `critic.timeoutMs`, long before. With a model or a level that OpenCode doesn't have, every review fails, and the push goes by the check alone. A line from OMH then says why.

## OpenCode's settings for the Conductor

The Conductor is an agent of its own, so what OpenCode's config sets under `agents.build` doesn't hold for it: no model, no prompt and no permission rule. **A command that you deny only there runs under the Conductor.** Set it under `agents.conductor` instead:

```json
{
  "agents": {
    "conductor": {
      "model": "provider/model",
      "permissions": [{ "action": "shell", "resource": "terraform apply *", "effect": "deny" }]
    }
  }
}
```

A rule in the config's top-level `permissions` holds for every agent, the Conductor too.

## Work in a git worktree

OMH checks the folder that the session is in. When the session moves to another worktree of the repo, its quest goes on there: OMH runs the check there, counts the Conductor's own runs there, and the Critic reads the change there. Any of these moves it:

- **Ask the Conductor**, as in "do this in a new worktree, and open a PR". It makes the worktree and moves the session.
- **`/worktrees`** in OpenCode's TUI makes a new worktree and moves the session into it. **`/cd <folder>`** moves it into a folder you already have.
- **`opencode run --worktree "…"`** starts a new session in a new worktree.

A move that you make while OMH runs the check waits for the check to end. The session then stays in the worktree, so your next task goes on there, on the same branch. `/cd <folder>` takes it back. Do that before you remove the worktree, since no command runs in a folder that is gone.

A worktree that OpenCode makes is under OpenCode's data folder, and it lacks:

- **What git ignores**, such as the installed packages or a `.env` file. The check can fail until they are there, so ask for the install first. OpenCode can also run a startup script of the project's in each worktree it makes.
- **A branch.** The worktree starts on a detached `HEAD`, so the Conductor has to make a branch before it can open a PR.
- **Work you haven't committed.** It stays in the folder you came from.
- **OMH, if a project config that git doesn't track installs it.** OpenCode loads plugins for each folder, so keep OMH's entry in your global config.

**A `cd` in a shell command doesn't move the session.** No check run there counts, and no review reads the change. So OMH refuses a quest's first push from such a worktree, and tells the Conductor to move the session there and push again. If it pushes from outside again, OMH asks you, and your yes sends the commit out with no check and no review. A push from another repo is that question at once.

## Known limits

- **Only the Conductor is gated.** Work by another agent, such as `build`, passes no check and no guard. In a git repo the Conductor is the default agent, unless `default_agent` in OpenCode's config names another.
- **A script has nobody to answer a question.** `opencode run` with no `--agent` runs the default agent, so the Conductor. OpenCode closes any question from OMH there, and the run exits 1. Its error ends in what OMH asked about: `OMH: a push needs your answer` or `OMH: a push needs this project's check`, and that push is refused, or `OMH: the check still fails`. So for a script that pushes, name the check in `AGENTS.md`, or answer in the TUI first. Name another agent for a script that is to run without OMH's checks.
- **The guard reads the command, not what it starts.** It can't see a push inside a shell script, a variable, a `$(…)` or quotes, as in `bash -c 'git push'`, or one by git's full path, as in `/usr/bin/git push`. It judges `env -C DIR git push` in the line's folder, not in `DIR`. And it takes `echo git push` for a push.
- **Work that went out unseen can miss its check at the stop too.** After such a push, as with `gt submit`, a remote has the commit, and OMH can take it for the work of others. It still checks the commit when the agent edited files with its edit tools in the same task, or OMH had checked its work there before. It doesn't when only shell commands or a subagent changed the files, when an earlier push did go through OMH, or when you ask for the push in a new prompt after the work has passed. That last one matters only if the push rebases the work first: the rebased commit goes out unchecked.
- **A push can still outrun a commit.** OpenCode runs the commands that the agent sends together side by side. OMH refuses a push sent after a commit that still runs, but not one sent just before it. And it refuses only once for a commit left running in the background. The new commit can then go out unchecked.
- **One commit a push.** OMH checks the commit that is checked out, so it refuses a push that sends another one, by the name of a branch or tag, or by sending all of them, as with `--tags`. A tag on the checked-out commit can go out with it. It reads the names before the command runs, so it also refuses a tag or branch made in the same command, and a name that only the shell knows, as in `git push origin "$BRANCH"`. One that the command moves, as with `git tag -f`, is checked where it was. OMH doesn't read what git's own config adds to a plain `git push`, through `push.default` or `remote.<name>.push`.
- **Outside a git repo OMH does nothing.**
- **OMH checks one folder at a time**, the one the session is in. A check run in another folder doesn't count, and a push from there goes out unchecked if you say yes. So [move the session](#work-in-a-git-worktree) to the worktree you want checked.
- **The Conductor doesn't start `general`**, OpenCode's own subagent that edits. It can start any other, those in your config or the project's included. To keep one from it, deny it to the `conductor` agent: `{ "action": "subagent", "resource": "my-agent", "effect": "deny" }` in `agents.conductor.permissions`.
- **Only the Conductor pushes.** A subagent that it starts, or one further down, can edit and commit, but OMH refuses its push. Its commit goes out with the Conductor's push, checked and reviewed as one change. This goes by the agent that the main session runs at that moment, so once you switch it to `build`, OMH refuses no push of a subagent there, also not of one that the Conductor started. Neither the Conductor nor its subagents can schedule an automation, or start or prompt another session: no check or guard sees what is done there.
- **A subagent works in the same files, at the same time.** OMH doesn't keep its edits apart from the Conductor's. A commit that it makes while the Conductor's push is judged can go out unchecked. The Conductor is told to let its subagents finish first, which is a request and not a lock.
- **OMH sees only what OpenCode does while the check runs.** When a tool call, a subagent, another session in the folder or a command that OpenCode runs in the background changes a file during a run that passes, the pass doesn't count, and OMH runs the check again. It can't see an edit of yours in an editor, one by a program outside OpenCode, by a command started with `&` or by a session opened in another folder of the repo, or one that is undone before the check ends. Such an edit can count as checked.
- **An agent of your own called `critic` becomes OMH's.** With the Critic on, OpenCode no longer lists yours, it can only read, and its prompt goes into each review. Rename it, or turn the Critic off.
- **OMH changes `explore` under every agent**, `build` too, since Scouts are that agent. Its shell runs only commands that read, such as `rg`, `git log` and `gh issue view`, with no redirect, variable or `$(…)` and no `find` over the whole disk or home directory, whatever your config allows. For a path outside your project it asks OpenCode's `external_directory` permission, as its `read` does, so one rule of yours holds both. Neither asks for a link in the project that leads out of it. Where that rule says `ask` and you allow it once, a line that also changes folder, as in `cd ../other && cat f`, can ask twice.
- **OMH is tested in OpenCode's terminal UI.** On OpenCode 2.5.1, the web app doesn't show a question from OMH, so a push that needs your answer waits until you stop the run. On 2.6 it does. The desktop app is untested.
- **Scouts can't use MCP tools**, though the Conductor can (#55). The same goes for a tool that another plugin adds, even where your config allows it on `explore`, unless the plugin registers it under a permission that a Scout has, such as `read`. Nor can they run a script (`execute`), even in a project that allows every tool. With OpenCode's `experimental.full_codemode` on they can, and there they may do only what they may outside one.
- **A file you always keep uncommitted brings a question at each new commit's push.** If it is untracked, name it in `.git/info/exclude` to end that. Do so above all for a file that a dev server keeps writing, such as its log: until then no run of the check beside the server gives a result for the push, and OMH makes the first one twice. The line at the stop and the question at the push name the file.
