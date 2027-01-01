# Set the check

The check is the command that OMH runs before a push, such as `npm test`. This guide sets it for a project. Pick one way:

| You want                               | Do this                                        |
| -------------------------------------- | ---------------------------------------------- |
| to get going, for yourself             | [answer OMH's question](#answer-omhs-question) |
| your team and their agents to share it | [name it in `AGENTS.md`](#name-it-in-agentsmd) |
| one command for every repo you open    | [set the option](#set-the-option)              |

**Name one command that runs all of what your CI runs.** To run several, join them with `&&`, or put them behind a script. [The check](../reference/check.md) has every form that OMH takes.

## Answer OMH's question

Where nothing names a check, the first push has OMH ask: **Which command checks this project?** In OpenCode's web app, [from 2.6 on](../reference/known-limits.md#where-it-is-tested), you type the answer in the chat box, so what you send while the question is open is your answer.

- **Type the command.** OMH runs it before this push, and from then on at each push, and each stop after files changed, when no run counts yet. It always runs at the repo's root. For a package's own check, type `cd packages/app && npm test`. When `AGENTS.md` gives several commands, OMH offers up to three of them to pick from.
- **Push this once without a check**: the commit goes out, unless the Critic's review blocks it. The next push asks again. A bare Enter in the TUI picks this one.
- **No check in this project**: this push and later ones go out on [the Critic's review](../reference/critic.md) alone, and OMH asks no more. A push from [a folder that the session isn't in](use-a-worktree.md) still needs your yes.
- **Don't push**: nothing goes out, and the next push asks again.

OMH keeps the command, or that there is none, for the whole repo: for later sessions and in every worktree. Your answer is in [`omh/check.json`](../reference/files.md) in the repo's git directory, so nobody else gets it. Until you have answered, nothing is checked at a stop, and a line says `OMH ▸ no check yet: OMH asks at the next push`.

**To change your answer**, or if you mistyped it, delete that file, or have the agent do it. OMH then asks at the next push.

## Name it in `AGENTS.md`

Give the file a `## Checks` section with one command, in a shell block:

````md
## Checks

```sh
npm run check
```
````

It wins over your answer and over every other section. Two things to know:

- **A list of commands is no check.** OMH can't tell which of them say that the work is good, whether they stand in one block or in two. Over several lines, end each but the last in `&&`.
- **To mention another command**, such as one that fixes the format, put it in the text beside the block. OMH doesn't read that.

## Set the option

The [`check` option](../reference/configuration.md#options) wins over `AGENTS.md` and over your answer, so it reaches far:

- **In the global config** it applies to every repo, whatever its own check is.
- **In a project's own config**, an entry for OMH replaces the global entry's options whole, so it has to repeat the others, such as `scout.model`. It must name the same version of OMH: with another one, the global entry loads and the project's is refused as a duplicate.

For one repo whose `AGENTS.md` names no single command, and that you can't edit, [answer OMH's question](#answer-omhs-question) instead. Where it does name one, OMH never asks, and only this option wins over it: set it in that repo's own config.

## Allow it where your rules restrict shell commands

If your OpenCode config asks about shell commands or denies them by default, allow the check, and `set -o pipefail` beside it. OMH puts that before some lines, so that their exit code tells the truth. The last rule that matches wins, so these go after the default:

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

Without the last rule, a line such as `npm run check | tail -20` is asked about or denied, and `opencode run` without `--auto` rejects it.

- [What happens when a rule asks or denies](../reference/check.md#its-permission)
- [Which commands the Critic reads with](../reference/critic.md#what-it-may-read), so that you can allow those too

## See which one OMH took

After the first quest, the line `OMH ✓ <command> passed` names it.
