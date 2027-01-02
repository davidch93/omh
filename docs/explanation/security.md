# Security

This page is for you if you are deciding whether to install OMH. It says what OMH runs, reads, keeps and sends, what holds each agent, and what OMH doesn't protect you from. Most claims link to the code, the test or the setting that holds them. A "host check" is [a test on a real OpenCode](../../packages/opencode2/host-check/checks), which CI runs every day.

To report a vulnerability, see [`SECURITY.md`](../../SECURITY.md).

## What OMH is on your machine

**OMH is code that runs inside OpenCode, with all the rights of your account.** It is no sandbox, for itself or for an agent. It has the pushes of its main agent, the Conductor, checked and reviewed.

It brings no other package along: its one dependency, zod, is inside the built file, and nothing runs at the install ([`pack.test.ts`](../../packages/opencode2/scripts/pack.test.ts)).

## What it runs

OMH starts two things, both from [`proc.ts`](../../packages/core/src/proc.ts), with a time limit. [A test](../../test/architecture.test.ts) fails if any other file starts a process.

- **git**, to see what changed ([`git.ts`](../../packages/core/src/git.ts)). OMH has it fetch and push nothing. Git can still start what your own git config sets up, such as Git LFS, and in a partial clone it fetches a file that it lacks.
- **Your project's check**, through `/bin/sh` ([`exec.ts`](../../packages/opencode2/src/exec.ts)). It gets [the environment of the Conductor's latest shell command](../reference/check.md#its-environment), so also a token that your terminal has set. OMH asks OpenCode's `shell` permission first, so a rule that denies the command keeps it from running (host check, [`own-run.ts`](../../packages/opencode2/host-check/checks/own-run.ts)).

**The repo can choose that command.** It comes from the repo's `AGENTS.md` or `CLAUDE.md`, or from OMH's options in the repo's own OpenCode config, so a pull or somebody's branch can change it. OpenCode allows every shell command unless you set a rule, so OMH runs the check unasked, once the Conductor stops with changes or pushes. See [a repo that you don't trust](#a-repo-that-you-dont-trust).

Every other command is an agent's, and goes through OpenCode's own shell tool. OMH changes [only a line that checks or pushes](../reference/check.md#what-omh-adds-to-the-agents-line), so that its exit code tells the truth.

## What it reads and keeps

- **It reads** your prompts, and the agents' commands and results, as OpenCode hands them over, the changed files, and `AGENTS.md` or `CLAUDE.md`, for the check. It looks up three variables of the environment, `OMH_DEBUG`, `SHELL` and `AI_AGENT` ([`index.ts`](../../packages/opencode2/src/index.ts)), and where your home and temp folders are. The environment that it passes to the check stays in memory ([`shell-env.ts`](../../packages/opencode2/src/shell-env.ts)).
- **It keeps** a few files in the repo's git directory: your prompts and answers, the end of each check run, what each review found, and the commands that checked or pushed. [The files page](../reference/files.md) lists them. [Only your account and an administrator](../reference/files.md#who-can-read-them) can open them ([`files.ts`](../../packages/core/src/files.ts) and its test).
- **In OpenCode's own record of a session, it keeps** what the Critic spent there, in dollars, as [the terminal UI shows it](../reference/critic.md#what-it-costs). No model gets it ([`critic-spent.ts`](../../packages/opencode2/src/sessions/critic-spent.ts); host check, [`spent.ts`](../../packages/opencode2/host-check/checks/spent.ts)).
- **Nothing in OMH's files is masked.** A token typed into a command is there as it was typed, and so is one that the check printed. Read a file before you share it.
- **Git keeps copies too.** To compare trees, OMH has git store each changed file, also one that you never added, but none that git ignores. Those copies have git's modes, so [another account that can read the repo](../reference/files.md#who-can-read-them) can read them.

## What it sends

**OMH's own code opens no network connection, and reports nothing to anyone.** [The same test](../../test/architecture.test.ts) fails if a file of OMH's uses `fetch`, a socket or a server.

Its agents run on the models that you set in OpenCode, and what an agent reads goes to its model:

- **The Conductor**, on your model: besides its own work, what OMH tells it, such as the last 40 lines of a failing check and what a review found ([`text.ts`](../../packages/core/src/text.ts)).
- **The Critic**: your prompts since the session's last push, the Conductor's questions with your answers, whether the check passed, the defects that sent a push back or that you let through, the diff, and what it opens ([`checklist.ts`](../../packages/core/src/review/checklist.ts)).
- **A Scout**: what the Conductor asks it, and what it opens.

The last two run on the Conductor's model, unless [an option or your OpenCode config](../reference/configuration.md#models) names another.

OpenCode adds the project's `AGENTS.md` to each agent's requests. Two more ways lead out:

- **The web.** The Conductor and a Scout can open any page, and OpenCode asks you only where a rule of yours says so. An address can carry what the agent has read.
- **Your `gh`.** The Critic and a Scout can open an issue or a PR of any repo that it can read, on the repo's own host alone ([`readonly.ts`](../../packages/core/src/readonly.ts); host check, [`helpers.ts`](../../packages/opencode2/host-check/checks/helpers.ts)).

### A file with a secret

**With no rule of yours, an agent can open a `.env` file, and it goes to its model.** OpenCode asks you before its `read` tool opens one, but not before a shell command such as `cat .env`, or before a search.

**The Critic may not open one**, since a review starts by itself, and nobody could answer in its session. OMH refuses it `read` on the files that OpenCode asks about by default, `*.env` and `*.env.*` but not `*.env.example`, and `cat`, `head` and `tail` on any file that starts with `.env`. No rule of yours or of a repo's lifts that (host check, [`helpers.ts`](../../packages/opencode2/host-check/checks/helpers.ts)). For every other file, `ask` counts as yes there, and only `deny` stops the Critic (the same check).

These rules, at the top level of your OpenCode config, make it less likely for the other agents, and hold for the Critic too:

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

**A repo's own config can lift these rules.** One under [`policies`](https://opencode.ai/docs/policies) in your global config it can't lift, such as `{ "action": "tool.use", "resource": "read:*.env", "effect": "deny" }`.

**Neither is a lock.** Yours stop `read` and a command such as `cat .env`, or `cat .env.example`, and not `cat ".env"`, which only the Critic is refused. What still gets through, for the Critic too:

- a search that comes across the file, such as `grep -r`, and OpenCode's `grep` tool, which can open it even when git ignores it
- a command that names it in another way, such as `cat .e*`, `cat prod.env` or `git show HEAD:.env`
- a link to it under another name
- the diff, when a commit holds the file
- without your last rule, any other command on one in a folder, such as `grep KEY api/.env`. OMH doesn't set that rule for the Critic itself, so that it can search for `process\.env`

A folder outside the project is no safer: only the Critic is kept out of it. So keep a secret that no model may see in no plain file that your account can read.

## What each agent may do

OpenCode's permissions and OMH's code hold these, and never a prompt (invariants 1 and 2 of [the architecture](architecture.md#invariants)).

### The Conductor

**Anything that your account can, unasked**, until a rule of yours says otherwise. OMH takes away a push that neither passed nor has your yes, OpenCode's `general` subagent, automations, and the tools that start or prompt another session. It also takes away a script's requests to OpenCode's own API that change a session or a project's setup script. The Conductor can still start a session with `opencode` in its shell.

_Held by [`ship/guard.ts`](../../packages/core/src/ship/guard.ts) and [`conductor.ts`](../../packages/core/src/conductor.ts); host checks, [`scripts.ts`](../../packages/opencode2/host-check/checks/scripts.ts) and [`subagents.ts`](../../packages/opencode2/host-check/checks/subagents.ts)_

### The Critic

It reads and searches the project, also with a short list of shell commands that only read. It can't edit, open a web page or start an agent.

_Held by [`readonly.ts`](../../packages/core/src/readonly.ts) and [`rules.ts`](../../packages/opencode2/src/permissions/rules.ts); host checks, [`agents.ts`](../../packages/opencode2/host-check/checks/agents.ts) and [`helpers.ts`](../../packages/opencode2/host-check/checks/helpers.ts)_

### A Scout, which is OpenCode's `explore`

The same as the Critic, and it opens web pages, but its scripts send nothing to one. It also reads outside the project where your `external_directory` rules allow. **With no such rule, that is any file you can read**, and nothing asks you.

_Held by [`scouts.ts`](../../packages/core/src/scouts.ts), [`rules.ts`](../../packages/opencode2/src/permissions/rules.ts) and [`outside.ts`](../../packages/opencode2/src/permissions/outside.ts); host check, [`scouts.ts`](../../packages/opencode2/host-check/checks/scouts.ts)_

### Your own subagents

What your rules for them allow. While the session runs the Conductor, one that it started can't push, or use OpenCode's tools or API to make an automation, set a project's setup script, or start or prompt another session.

_Held by [`ship/guard.ts`](../../packages/core/src/ship/guard.ts) and [`conductor.ts`](../../packages/core/src/conductor.ts); host check, [`subagents.ts`](../../packages/opencode2/host-check/checks/subagents.ts)_

### `plan`, `build` and any other agent

What OpenCode and your rules allow. **OMH holds none of them.** OpenCode's own rules keep the edit tools of `plan` to its plan file, but its shell can write and push.

## A repo that you don't trust

**A repo's own OpenCode config wins over yours** (host check, [`setup.ts`](../../packages/opencode2/host-check/checks/setup.ts)). It is `opencode.json`, `opencode.jsonc` or a file in `.opencode/`, and it can:

- lift your `permissions` rules, but not the ones that OMH sets on an agent (host check, [`agents.ts`](../../packages/opencode2/host-check/checks/agents.ts)), nor a deny under `policies` in your global config, which [OpenCode puts first](https://opencode.ai/docs/policies#precedence)
- load a plugin, which is code with your rights, or make another agent the default
- [replace OMH's options](../how-to/set-the-check.md#set-the-option): the check, whether the Critic reads your change, and on which model

So start OpenCode without it:

```sh
OPENCODE_DISABLE_PROJECT_CONFIG=1 opencode --standalone
```

`--standalone` gives you a server of your own, since one that runs already doesn't get the variable. OpenCode's docs name it only for `AGENTS.md`, which your agents then don't get either, so a host check holds that it keeps the config out. OMH still takes the check from the repo's `AGENTS.md`, so [have OpenCode ask about shell commands](../how-to/set-the-check.md#allow-it-where-your-rules-restrict-shell-commands) too.

That is still no sandbox. Code that may be hostile belongs in a container, or on a machine that holds nothing of yours.

## What it doesn't protect you from

- **A push that the guard doesn't see.** It holds `git push`, `gh pr create`, `glab mr create` and what you add to [`ship.patterns`](../reference/configuration.md#options), so no `npm publish`, `gh pr merge` or deploy. It reads shell commands, and not what they start, so a push in a script or by another tool goes out unchecked. It is a guardrail for an agent that works with you, and no security boundary. [What the guard can't see](../reference/known-limits.md#what-the-guard-cant-see) has the list.
- **Any other agent, and OMH not running.** Work by `build` passes no check. When OMH can't load, OpenCode goes on without it, and pushes go out unchecked: [how to tell](../../README.md#when-omh-isnt-running).
- **An OpenCode release that OMH wasn't tested on.** On a newer one of the same major version, OMH loads, and says so in each session. Its guards may miss a push there, or a new way for an agent to get past them, and nothing else will tell you ([where it is tested](../reference/known-limits.md#where-it-is-tested)). Leaving every push unchecked until the next OMH would be worse, so OMH doesn't refuse.
- **An agent that types into another session's terminal.** It can answer OMH's questions there, such as "Push anyway?". OMH sees a key press, and can't tell whose it is. `opencode run` takes no answer from anyone, so have it start sessions that way: [let one agent lead several](../how-to/use-a-worktree.md#let-one-agent-lead-several-sessions).
- **An agent that changes the check.** The Conductor can edit `AGENTS.md`, the script behind the check, or [your kept answer](../how-to/set-the-check.md#answer-omhs-question). The Critic sees the first two in the diff, but not the third.
- **Instructions hidden in what an agent reads**, such as an issue, a web page or a dependency. OMH marks each line of a failing check's output, so that a model is less likely to follow one ([why](quest-graph.md#when-the-check-fails)), and marks nothing else. Your permission rules are the limit on what such an instruction can do.
- **Other people's comments on a pull request, which [`/fix-pr`](../reference/commands.md#fix-pr) reads.** On a public repo, anyone can write one that asks the agent for a secret. The command tells the agent to refuse that, which is a request to the model. What holds is OpenCode's permissions, and OMH's guard at the push. The guard doesn't hold the replies that the agent posts, so only a permission rule of yours can.
- **What the check does.** It runs as any command of yours. Your rules see its command line, and not what a script in it starts. When a line can hide a command, as with `$(…)`, OMH asks about the whole line too (host check, [`own-run.ts`](../../packages/opencode2/host-check/checks/own-run.ts)).
- **A link in the project that leads out of it.** OpenCode's `read` follows it, and so does the shell of the Critic and of a Scout ([`outside.ts`](../../packages/opencode2/src/permissions/outside.ts) and its test; for the Critic also a host check, [`helpers.ts`](../../packages/opencode2/host-check/checks/helpers.ts)).
- **OpenCode's `cd` tool**, which is off unless you turn on its experiment `machines`. After a `cd` to another repo, OMH can take that repo's check for this one's, and let a push from there out unchecked.

## How a release is made and checked

**The maintainer builds each release from a commit on `main`, on their own machine.** Its tag names a commit that holds the built package alone, and that commit's parent is the source ([the release guide](../how-to/release.md)). The tags and the build aren't signed. Instead you can make the build again, with git and the Bun version that `package.json` pins:

```sh
git clone https://github.com/davidch93/omh && cd omh
TAG="$(git tag --list 'v*' --sort=-v:refname | head -n 1)"
git checkout "$TAG^"
bun run pack
git rev-parse "$TAG"
```

The last two name the same commit. This takes the newest version: to check another one, set `TAG` to it. **If they differ, compare `bun --version` with `packageManager` in `package.json` first**: another Bun builds another commit from the same source.

- **A version's tag can't be moved or deleted**, by the maintainer either, while [this ruleset](https://github.com/davidch93/omh/rules/30237733) stands.
- **The tag `stable` moves with each release**, and whoever may push to this repo can move it. OMH never upgrades by itself: OpenCode's `/plugins` says when the tag has moved, and `opencode plugin update` then installs what it names.
- **For code that never changes, install a version**, as in `github:davidch93/omh#v<version>`. A fix then reaches you only once you change it by hand.
- **`main` takes changes only through a PR that passed the check** ([ruleset](https://github.com/davidch93/omh/rules/29359966)). CI pins each action to a commit and has a token that can only read ([workflows](../../.github/workflows)). [Dependabot](../../.github/dependabot.yml) proposes new versions once a week, which is also how a fix in zod arrives: it has no faster way for Bun's lockfile.
