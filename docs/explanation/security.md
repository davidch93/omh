# Security

This page is for you if you are deciding whether to install OMH. It says what OMH runs, reads, keeps and sends, what holds each agent, and what OMH doesn't protect you from. Each claim links to the code, the test or the setting that holds it. A "host check" is [a test on a real OpenCode](../../packages/opencode2/host-check/checks), which CI runs every day, and the number beside it is in the test's name.

To report a vulnerability, see [`SECURITY.md`](../../SECURITY.md).

## What OMH is on your machine

**OMH is code that runs inside OpenCode, with all the rights of your account.** It is no sandbox, for itself or for an agent. It has the pushes of its main agent, the Conductor, checked and reviewed.

It brings no other package along: its one dependency, zod, is inside the built file, and nothing runs at the install ([`pack.test.ts`](../../packages/opencode2/scripts/pack.test.ts)).

## What it runs

OMH starts two things, both from [`proc.ts`](../../packages/core/src/proc.ts), with a time limit. [A test](../../test/architecture.test.ts) fails if any other file starts a process.

- **git**, to see what changed ([`git.ts`](../../packages/core/src/git.ts)). OMH has it fetch and push nothing. Git can still start what your own git config sets up, such as Git LFS, and in a partial clone it fetches a file that it lacks.
- **Your project's check**, through `/bin/sh` ([`exec.ts`](../../packages/opencode2/src/exec.ts)). It gets the environment of the Conductor's latest shell command, so also a token that your terminal has set. OMH asks OpenCode's `shell` permission first, so a rule that denies the command keeps it from running (host check, #132).

**The repo can choose that command.** It comes from the repo's `AGENTS.md` or `CLAUDE.md`, or from OMH's options in the repo's own OpenCode config, so a pull or somebody's branch can change it. OpenCode allows every shell command unless you set a rule, so OMH runs the check unasked, once the Conductor stops with changes or pushes. See [a repo that you don't trust](#a-repo-that-you-dont-trust).

Every other command is an agent's, and goes through OpenCode's own shell tool. OMH changes [only a line that checks or pushes](../reference/configuration.md#in-a-project-that-restricts-shell-commands), so that its exit code tells the truth.

## What it reads and keeps

- **It reads** your prompts, and the agents' commands and results, as OpenCode hands them over, the changed files, and `AGENTS.md` or `CLAUDE.md`, for the check. It looks up three variables of the environment, `OMH_DEBUG`, `SHELL` and `AI_AGENT` ([`index.ts`](../../packages/opencode2/src/index.ts)), and where your home and temp folders are. The environment that it passes to the check stays in memory ([`shell-env.ts`](../../packages/opencode2/src/shell-env.ts)).
- **It keeps** a few files in the repo's git directory: your prompts and answers, the end of each check run, what each review found, and the commands that checked or pushed. [The files page](../reference/files.md) lists them. [Only your account and an administrator](../reference/files.md#who-can-read-them) can open them ([`files.ts`](../../packages/core/src/files.ts) and its test).
- **Nothing in them is masked.** A token typed into a command is there as it was typed, and so is one that the check printed. Read a file before you share it.
- **Git keeps copies too.** To compare trees, OMH has git store each changed file, also one that you never added, but none that git ignores. Those copies have git's modes, so [another account that can read the repo](../reference/files.md#who-can-read-them) can read them.

## What it sends

**OMH's own code opens no network connection, and reports nothing to anyone.** [The same test](../../test/architecture.test.ts) fails if a file of OMH's uses `fetch`, a socket or a server.

Its agents run on the models that you set in OpenCode, and what an agent reads goes to its model:

| Agent         | Its model gets                                                                                                                                                             | Which model                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| The Conductor | besides its own work, what OMH tells it, such as the last 40 lines of a failing check and what a review found ([`text.ts`](../../packages/core/src/text.ts))               | yours                                                                                                                |
| The Critic    | your prompts since the session's last push, your answers to the Conductor's questions, the diff, and what it opens ([`brief.ts`](../../packages/core/src/review/brief.ts)) | the Conductor's, unless [`critic.model`](../reference/configuration.md#models) or your OpenCode config names another |
| A Scout       | what the Conductor asks it, and what it opens                                                                                                                              | the Conductor's, unless [`scout.model`](../reference/configuration.md#models) or your OpenCode config names another  |

OpenCode adds the project's `AGENTS.md` to each. Two more ways lead out:

- **The web.** The Conductor and a Scout can open any page, and OpenCode asks you only where a rule of yours says so. An address can carry what the agent has read.
- **Your `gh`.** The Critic and a Scout can open an issue or a PR of any repo that it can read, on the repo's own host alone ([`readonly.ts`](../../packages/core/src/readonly.ts); host check, #82).

### A file with a secret

**With no rule of yours, an agent can open a `.env` file, and it goes to its model.** OpenCode asks you before its `read` tool opens one, but not before a shell command such as `cat .env`, or before a search.

**The Critic may not open one**, since a review starts by itself, and nobody could answer in its session. OMH refuses it `read` on the files that OpenCode asks about by default, `*.env` and `*.env.*` but not `*.env.example`, and `cat`, `head` and `tail` on any file that starts with `.env`. No rule of yours or of a repo's lifts that (host check, #159). For every other file, `ask` counts as yes there, and only `deny` stops the Critic (host check, #134).

These rules, at the top level of your OpenCode config, make it less likely for the other agents too:

```json
{
  "permissions": [
    { "action": "read", "resource": "*.env", "effect": "deny" },
    { "action": "read", "resource": "*.env.*", "effect": "deny" },
    { "action": "read", "resource": "*.env.example", "effect": "allow" },
    { "action": "shell", "resource": "* .env*", "effect": "deny" },
    { "action": "shell", "resource": "*/.env*", "effect": "deny" }
  ]
}
```

**The last rule also stops a search for `process\.env`**, since OpenCode reads a `\` in a command as a `/`. Leave it out if your agents need that search.

**Neither is a lock.** Yours stop `read` and a command such as `cat .env`, or `cat .env.example`, and not `cat ".env"`, which only the Critic is refused. What still gets through, for the Critic too:

- a search that comes across the file, such as `grep -r`, and OpenCode's `grep` tool, which can open it even when git ignores it
- a command that names it in another way, such as `cat .e*`, `cat prod.env` or `git show HEAD:.env`
- a link to it under another name
- the diff, when a commit holds the file
- for the Critic alone, any other command on one in a folder, such as `grep KEY api/.env`. OMH leaves your last rule out there, so that the Critic can search for `process\.env`

A folder outside the project is no safer: only the Critic is kept out of it. So keep a secret that no model may see in no plain file that your account can read.

## What each agent may do

OpenCode's permissions and OMH's code hold these, and never a prompt (invariants 1 and 2 of [the architecture](architecture.md#7-invariants)).

| Agent                                  | What it may do                                                                                                                                                                                                | What holds it                                                                                                                                              |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Conductor                          | **Anything that your account can, unasked**, until a rule of yours says otherwise. OMH takes away a push that neither passed nor has your yes, OpenCode's `general` subagent, automations, and other sessions | [`ship/guard.ts`](../../packages/core/src/ship/guard.ts), [`conductor.ts`](../../packages/core/src/conductor.ts)                                           |
| The Critic                             | Read and search the project, also with a short list of shell commands that only read. It can't edit, open a web page or start an agent                                                                        | [`readonly.ts`](../../packages/core/src/readonly.ts), [`rules.ts`](../../packages/opencode2/src/permissions/rules.ts); host checks, #8, #82, #134 and #159 |
| A Scout, which is OpenCode's `explore` | The same, and read the web. It also reads outside the project where your `external_directory` rules allow. **With no such rule, that is any file you can read**, and nothing asks you                         | [`scouts.ts`](../../packages/core/src/scouts.ts), [`outside.ts`](../../packages/opencode2/src/permissions/outside.ts); host checks, #8 and #134            |
| Your own subagents                     | What your rules for them allow. While the session runs the Conductor, one that it started can't push, make an automation or reach another session                                                             | [`ship/guard.ts`](../../packages/core/src/ship/guard.ts), [`conductor.ts`](../../packages/core/src/conductor.ts); host check, #152                         |
| `plan`, `build` and any other agent    | What OpenCode and your rules allow. **OMH holds none of them.** OpenCode's own rules keep the edit tools of `plan` to its plan file, but its shell can write and push                                         | OpenCode, [as measured](spikes/helpers-and-render.md)                                                                                                      |

## A repo that you don't trust

**A repo's own OpenCode config wins over yours** (host check, #136). It is `opencode.json`, `opencode.jsonc` or a file in `.opencode/`, and it can:

- lift your permission rules, but not the ones that OMH sets on an agent (host check, #8)
- load a plugin, which is code with your rights, or make another agent the default
- [replace OMH's options](../reference/configuration.md#as-an-option): the check, whether the Critic reads your change, and on which model

So start OpenCode without it:

```sh
OPENCODE_DISABLE_PROJECT_CONFIG=1 opencode --standalone
```

`--standalone` gives you a server of your own, since one that runs already doesn't get the variable. OpenCode's docs don't name it, so the host check holds it. The repo's `AGENTS.md` still names the check, so [have OpenCode ask about shell commands](../reference/configuration.md#in-a-project-that-restricts-shell-commands) too.

That is still no sandbox. Code that may be hostile belongs in a container, or on a machine that holds nothing of yours.

## What it doesn't protect you from

- **A push that the guard doesn't see.** It holds `git push`, `gh pr create`, `glab mr create` and what you add to [`ship.patterns`](../reference/configuration.md#options), so no `npm publish`, `gh pr merge` or deploy. And it reads the command, not what it starts: a push in a script or in `bash -c '…'` goes out unchecked. It is a guardrail for an agent that works with you, and no security boundary. [The known limits](../reference/configuration.md#known-limits) have more.
- **Any other agent, and OMH not running.** Work by `build` passes no check. When OMH can't load, OpenCode goes on without it, and pushes go out unchecked: [how to tell](../../README.md#when-omh-isnt-running).
- **An agent that changes the check.** The Conductor can edit `AGENTS.md`, the script behind the check, or [your kept answer](../reference/configuration.md#answer-omhs-question). The Critic sees the first two in the diff, but not the third.
- **Instructions hidden in what an agent reads**, such as an issue, a web page or a dependency. OMH marks each line of a failing check's output, so that a model is less likely to follow one ([why](architecture.md#5-escalation-ladder)), and marks nothing else. Your permission rules are the limit on what such an instruction can do.
- **Other people's comments on a pull request, which [`/fix-pr`](../reference/commands.md#fix-pr) reads.** On a public repo, anyone can write one that asks the agent for a secret. The command tells the agent to refuse that, which is a request to the model. What holds is OpenCode's permissions, and OMH's guard at the push. The guard doesn't hold the replies that the agent posts, so only a permission rule of yours can.
- **What the check does.** It runs as any command of yours. Your rules see its command line, and not what a script in it starts. When a line can hide a command, as with `$(…)`, OMH asks about the whole line too (host check, #132).
- **A link in the project that leads out of it.** OpenCode's `read` follows it, and so does the shell of the Critic and of a Scout (host check, #134).
- **OpenCode's `cd` tool**, which is off unless a config sets `experimental.machines`. After a `cd` to another repo, OMH can take that repo's check for this one's, and let a push from there out unchecked ([#147](https://github.com/davidch93/omh/issues/147)).

## How a release is made and checked

**The maintainer builds each release from a commit on `main`, on their own machine.** Its tag names a commit that holds the built package alone, and that commit's parent is the source ([the release guide](../how-to/release.md)). The tags and the build aren't signed. Instead you can make the build again, with git and the Bun version that `package.json` pins:

```sh
git clone https://github.com/davidch93/omh && cd omh
git checkout 'v0.4.0^'
bun run pack
git rev-parse v0.4.0
```

The last two name the same commit.

- **A version's tag, such as `v0.4.0`, can't be moved or deleted**, by the maintainer either, while [this ruleset](https://github.com/davidch93/omh/rules/30237733) stands.
- **The tag `stable` moves with each release**, and whoever may push to this repo can move it. OMH never upgrades by itself: OpenCode's `/plugins` says when the tag has moved, and `opencode plugin update` then installs what it names.
- **For code that never changes, install a version**, as in `github:davidch93/omh#v0.4.0`. A fix then reaches you only once you change it by hand.
- **`main` takes changes only through a PR that passed the check** ([ruleset](https://github.com/davidch93/omh/rules/29359966)). CI pins each action to a commit and has a token that can only read ([workflows](../../.github/workflows)). [Dependabot](../../.github/dependabot.yml) proposes new versions once a week, which is also how a fix in zod arrives: it has no faster way for Bun's lockfile.
