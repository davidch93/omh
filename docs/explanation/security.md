# Security

This page is for you if you are deciding whether to install OMH. It says what OMH runs, reads, keeps and sends, what holds each agent, and what OMH doesn't protect you from. Each claim links to the code, the test or the setting that holds it. A "host check" is [a test on a real OpenCode](../../packages/opencode2/host-check/checks.ts), which CI runs every day, and the number beside it is in the test's name.

To report a hole, see [`SECURITY.md`](../../SECURITY.md).

## What OMH is on your machine

**OMH is code that runs inside OpenCode, with all the rights of your account.** It is no sandbox, for itself or for an agent. It checks and reviews what its main agent, the Conductor, pushes, and that is all it guards.

It brings no other package along: its one dependency, zod, is inside the built file, and nothing runs at the install ([`pack.test.ts`](../../packages/opencode2/scripts/pack.test.ts)).

## What it runs

OMH starts two things, both from [`proc.ts`](../../packages/core/src/proc.ts), with a time limit. [A test](../../test/architecture.test.ts) fails if any other file starts a process.

- **git**, to see what changed ([`git.ts`](../../packages/core/src/git.ts)). OMH has it fetch and push nothing. Git can still start what your own git config sets up, such as Git LFS, and in a partial clone it fetches a file that it lacks.
- **Your project's check**, through `/bin/sh` ([`exec.ts`](../../packages/opencode2/src/exec.ts)). It gets the environment of the Conductor's latest shell command, so also a token that your terminal has set. OMH asks OpenCode's `shell` permission first, as for the Conductor's own run: a rule that denies the command keeps it from running (host check, #132).

**In a repo you cloned, its `AGENTS.md` can name the check.** OpenCode allows every shell command unless you set a rule, so OMH then runs that command unasked, once the Conductor stops with changes or pushes. For a repo that you don't trust, [have OpenCode ask first](../reference/configuration.md#in-a-project-that-restricts-shell-commands).

Every other command is an agent's, and goes through OpenCode's own shell tool.

## What it reads and keeps

- **It reads** your prompts and the agents' commands, as OpenCode hands them over, the changed files, and `AGENTS.md` or `CLAUDE.md`, for the check. Of the environment it uses three variables itself, `OMH_DEBUG`, `SHELL` and `AI_AGENT` ([`index.ts`](../../packages/opencode2/src/index.ts)). The environment that it passes to the check stays in memory ([`shell-env.ts`](../../packages/opencode2/src/shell-env.ts)).
- **It keeps** a few files in the repo's git directory: your prompts, the end of each check run, what each review found, and the commands that checked or pushed. [The files page](../reference/files.md) lists them. [Only your account](../reference/files.md#who-can-read-them) can open them ([`files.ts`](../../packages/core/src/files.ts) and its test).
- **Nothing in them is masked.** A token typed into a command is there as it was typed, and so is one that the check printed. Read a file before you share it.
- **Git keeps copies too.** To compare trees, OMH has git store each changed file, also one that you never added, but none that git ignores. Those copies have git's modes, so [another account that can read the repo](../reference/files.md#who-can-read-them) can read them.

## What it sends

**OMH's own code opens no network connection, and reports nothing to anyone.** [The same test](../../test/architecture.test.ts) fails if a file of OMH's uses `fetch`, a socket or a server.

Its agents run on the models that you set in OpenCode, and what an agent reads goes to its model:

| Agent         | Its model gets                                                                                                                                               | Which model                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| The Conductor | besides its own work, what OMH tells it, such as the last 40 lines of a failing check and what a review found ([`text.ts`](../../packages/core/src/text.ts)) | yours                                                                                                                |
| The Critic    | your prompts for the task, the diff, the project's `AGENTS.md`, and what it opens ([`brief.ts`](../../packages/core/src/review/brief.ts))                    | the Conductor's, unless [`critic.model`](../reference/configuration.md#models) or your OpenCode config names another |
| A Scout       | what the Conductor asks it, and what it opens                                                                                                                | the Conductor's, unless [`scout.model`](../reference/configuration.md#models) or your OpenCode config names another  |

The Critic and a Scout can also open an issue or a PR with your `gh`, on the repo's own host alone (host check, #82).

**What an agent may open can hold a secret, such as a `.env` file.** OpenCode asks you before its `read` tool opens one. That holds less than it seems to:

- **The Critic opens it unasked.** Nobody could answer a question in its session, so there `ask` counts as yes. Only `deny` stops it (host check, #134).
- **No agent's shell asks**: `cat .env` is a shell command, and no `read`.

So deny both. At the top level of your OpenCode config, this holds for every agent:

```json
{
  "permissions": [
    { "action": "read", "resource": "*.env", "effect": "deny" },
    { "action": "shell", "resource": "* .env*", "effect": "deny" },
    { "action": "shell", "resource": "*/.env*", "effect": "deny" }
  ]
}
```

It stops the usual commands, such as `cat .env`. It doesn't stop one that searches every file, such as `grep -r`, or a script that opens the file. **So keep a secret that no model may see outside the project**, and see below where a Scout may read.

## What each agent may do

OpenCode's permissions and OMH's code hold these, and never a prompt (invariants 1 and 2 of [the architecture](architecture.md#7-invariants)). A project's own config can't lift a rule that OMH sets on an agent (host check, #8).

| Agent                                  | What it may do                                                                                                                                                                        | What holds it                                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| The Conductor                          | What your rules allow. OMH takes four things away: a push that neither passed nor has your yes, OpenCode's `general` subagent, automations, and other sessions                        | [`ship/guard.ts`](../../packages/core/src/ship/guard.ts), [`conductor.ts`](../../packages/core/src/conductor.ts)                         |
| The Critic                             | Read and search the project, also with a short list of shell commands that only read. It can't edit, open a web page or start an agent                                                | [`readonly.ts`](../../packages/core/src/readonly.ts), [`rules.ts`](../../packages/opencode2/src/rules.ts); host checks, #8, #82 and #134 |
| A Scout, which is OpenCode's `explore` | The same, and read the web. It also reads outside the project where your `external_directory` rules allow. **With no such rule, that is any file you can read**, and nothing asks you | [`scouts.ts`](../../packages/core/src/scouts.ts), [`outside.ts`](../../packages/opencode2/src/outside.ts); host checks, #8 and #134      |
| Your own subagents                     | What your rules for them allow. One that the Conductor started can't push, make an automation or reach another session                                                                | [`ship/guard.ts`](../../packages/core/src/ship/guard.ts), [`conductor.ts`](../../packages/core/src/conductor.ts); host check, #152       |
| `plan`, `build` and any other agent    | What OpenCode and your rules allow. **OMH holds none of them.** OpenCode keeps the edit tools of `plan` to its plan file, but not its shell, which can write and push                 | OpenCode                                                                                                                                 |

## What it doesn't protect you from

- **A push that the guard can't see.** The guard reads the command, not what it starts, so a push in a script or in `bash -c '…'` goes out unchecked. It is a guardrail for an agent that works with you, and no security boundary. [The known limits](../reference/configuration.md#known-limits) name each way past it that we know.
- **Any other agent, and OMH not running.** Work by `build` passes no check. When OMH can't load, OpenCode goes on without it, and pushes go out unchecked: [how to tell](../../README.md#when-omh-isnt-running).
- **A project's own OpenCode config.** OpenCode reads it, so a repo that you cloned can make another agent the default, [change OMH's options](../reference/configuration.md#as-an-option), such as turning the Critic off, or load a plugin of its own. Look at it before you open a repo that you don't trust.
- **Instructions hidden in what an agent reads**, such as an issue, a web page or a dependency. OMH marks each line of a failing check's output, so that a model is less likely to follow one ([why](architecture.md#5-escalation-ladder)), and marks nothing else. The Conductor can do what your permission rules allow, so those are your limit.
- **What the check does.** It runs as any command of yours. Your rules see its command line, and not what a script in it starts. When a line can hide a command, as with `$(…)`, OMH asks about the whole line too (host check, #132).
- **A link in the project that leads out of it.** OpenCode's `read` follows it, and so does the shell of the Critic and of a Scout (host check, #134).
- **OpenCode's `cd` tool**, which is off unless a config sets `experimental.machines`. After a `cd` to another repo, OMH can take that repo's check for this one's, and let a push from there out unchecked ([#147](https://github.com/davidch93/omh/issues/147)).

## How a release is made and checked

**The maintainer builds each release from a commit on `main`, on their own machine.** Its tag names a commit that holds the built package alone, and that commit's parent is the source ([the release guide](../how-to/release.md)). The tags and the build aren't signed. Instead you can make the build again, with git and the Bun version that `package.json` pins:

```sh
git clone https://github.com/davidch93/omh && cd omh
git checkout 'v0.3.0^'
bun run pack
git rev-parse v0.3.0
```

The last two name the same commit.

- **A version's tag, such as `v0.3.0`, can't be moved or deleted**, by the maintainer either, while [this ruleset](https://github.com/davidch93/omh/rules/30237733) stands.
- **The tag `stable` moves with each release**, and whoever may push to this repo can move it. OMH never upgrades by itself: OpenCode's `/plugins` says when the tag has moved, and `opencode plugin update` then installs what it names. **For code that never changes, install a version**, as in `github:davidch93/omh#v0.3.0`.
- **`main` takes changes only through a PR that passed the check** ([ruleset](https://github.com/davidch93/omh/rules/29359966)). CI pins each action to a commit and has a token that can only read ([workflows](../../.github/workflows)). Dependabot proposes new versions once a week, which is also how a fix in zod arrives: it has no faster way for Bun's lockfile.
