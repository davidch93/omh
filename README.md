<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
    <img src=".github/assets/logo.svg" alt="OMH" width="330">
  </picture>
  <br>
  No proof, no push.
</h1>

<p align="center">
  OMH is an OpenCode 2 plugin that holds your coding agent's <code>git push</code><br>
  until your own check has passed on that exact commit, or you say yes.<br>
  Before a task's first push, a second agent reads the change too.
</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="docs/tutorials/first-quest.md">Ten-minute tutorial</a> ·
  <a href="docs/explanation/architecture.md">How it works</a> ·
  <a href="docs/explanation/security.md">Security</a>
</p>

<p align="center">
  <a href="https://github.com/davidch93/omh/actions/workflows/check.yml"><img src="https://github.com/davidch93/omh/actions/workflows/check.yml/badge.svg?branch=main" alt="check"></a>
  <a href="https://github.com/davidch93/omh/releases/latest"><img src="https://img.shields.io/github/v/release/davidch93/omh?color=16163A" alt="latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/davidch93/omh?color=16163A" alt="MIT licence"></a>
</p>

<p align="center">
  <img src=".github/assets/demo.svg" width="800" alt="An example session. You type /ship. OMH holds the push: npm test passes on 3f2a1b9, but the Critic finds a blocking defect, so the push is refused. The Conductor fixes it, and the next commit passes both and goes out.">
</p>
<p align="center"><sub>The tests were green. The bug was real. The push waited. <em>(An example, shortened.)</em></sub></p>

## "Done, all tests pass" is a claim

OMH wants the exit code. It is code that stands between the agent and your remote, not a line in a prompt that a model can forget.

- **Your check, on the exact commit.** OMH uses the command your project already has, such as `npm test`, and records its exit code for those exact files. Change a line, and the old pass no longer counts.
- **A second reader.** The Critic, an agent that can only read, goes through the change before a task's first push. A blocking defect sends the work back, with the reason.
- **You, when only you can decide.** A check that still fails after 3 rounds, or a defect the agent didn't fix, becomes a question to you. Every loop has an end.

## Install

```sh
opencode plugin add "github:davidch93/omh#stable"
```

This adds OMH to your global OpenCode config. You need git and OpenCode 2.5 or 2.6, from 2.5.1 on: `opencode --version` says which you have. Homebrew's `opencode-v2` installs it as `opencode`, and npm's `@opencode/cli` as both `opencode` and `opencode2`.

Then open any git repo in OpenCode:

1. **The prompt box says Conductor.** That is OMH's agent, and you didn't have to pick it.
2. **Give it a task**, then type `/ship`.
3. **At the first push, OMH asks which command checks the project**, unless its `AGENTS.md` names one. Type the one that runs what your CI runs. OMH keeps your answer for that repo, and [runs that command](docs/reference/configuration.md#the-check) at each stop and push from then on.

Your projects need no setup. New to it? [Your first quest](docs/tutorials/first-quest.md) walks through all of this in a project that you throw away.

> [!IMPORTANT]
> **If your OpenCode config sets anything under `agents.build`**, such as a model or a permission rule, copy it to `agents.conductor`: [the Conductor doesn't get it](docs/reference/configuration.md#opencodes-settings-for-the-conductor) otherwise.

OMH runs inside OpenCode, with all the rights of your account: [what it runs, reads, keeps and sends](docs/explanation/security.md).

### Make it yours

**Share the check with your team**, and have it from the first task on: name it in the project's `AGENTS.md`. Join several commands with `&&`, or put them in a script: OMH takes no check from a list.

````md
## Checks

```sh
npm run check
```
````

The line `OMH ✓ <command> passed` at the end of a task shows which check OMH took.

**Give the Critic a second model.** It reads each change on the model you work on, unless [`critic.model`](docs/reference/configuration.md#pick-the-critics-model) names another.

### Upgrade

In the folder of a project that you have open in OpenCode, run:

```sh
opencode plugin update
```

It updates your other plugins too. OMH never upgrades by itself: `/plugins` says `update available` when there is a new release, and the [changelog](CHANGELOG.md) says what is in it.

<details>
<summary>Upgrade OMH alone, or from a pinned version</summary>

<br>

To upgrade OMH alone, name it: `opencode plugin update "github:davidch93/omh#stable"`. In a folder that OpenCode hasn't loaded yet, `opencode plugin update` can say `No plugin updates available` when there is one, and the command that names OMH `Plugin is not configured`: open the project in OpenCode, then run it again.

**If the `plugins` entry in your config names a version**, as in `#v0.2.0`, OMH stays on that version. To upgrade, change it to `#stable` by hand. Don't run `plugin add` for that: it adds a second entry, and OpenCode keeps running the old version.

</details>

## A day's work

| When                                                        | You type                                            |
| ----------------------------------------------------------- | --------------------------------------------------- |
| There is something to do                                    | the task, or "fix issue 42 and open a pull request" |
| The work is good                                            | `/ship`                                             |
| The pull request has comments, a failed check or a conflict | `/fix-pr`                                           |

[The two commands](docs/reference/commands.md) come with OMH, and what you type after one goes with it, as in `/ship for issue 42`.

## How it works

<p align="center">
  <img src=".github/assets/flow.svg" width="800" alt="How OMH works. You give the Conductor a task, and it does the work. Then OMH holds the push: your check has to pass on those exact files, and before a task's first push the Critic reads the change. A failure or a blocking defect goes back to the Conductor with the reason. If the check still fails after 3 rounds, or a defect is left unfixed, OMH asks you. The change is pushed with that proof, or with your yes.">
</p>

OMH takes the work through one graph, declared in code. The Conductor does the work its own way. Each time it stops with changes, OMH makes sure your check passed on exactly those files. [The full graph](docs/explanation/architecture.md#2-the-graph) shows every step and what leads to it.

Three agents, each with a character's name beside its role. OpenCode's agent picker and your config go by the id:

| Who                               | What it does                                                                              | Agent id                  |
| --------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------- |
| Headmaster Dumbledore (Conductor) | does the work, can hand a part to a subagent of your own, and is the only one that pushes | `conductor`               |
| Professor Snape (Critic)          | reads your change before a task's first push                                              | `critic`                  |
| Hermione Granger (Scout)          | looks things up for the Conductor, and only reads                                         | `explore`, OpenCode's own |

## What you can count on

**A `git push` by the Conductor goes out only if your project's check passed on that commit, or you said yes.**

That is one check: any other that your `AGENTS.md` asks for is up to the agent. Once you have told OMH that a project has no check, its pushes go out on the Critic's review alone. OMH reads the agent's commands, so it can't see a push inside a shell script. The guarantee is only as good as your check.

**The Critic finds what a check can't, but not everything.** It [reads each change](docs/reference/configuration.md#the-critic) before a task's first push, and refuses the push over a blocking defect. In the later part of a field trial, 48 tasks in three private repos, it refused four pushes, each over a real defect, while OMH's own run of the check found none. In the earlier part, one of its three refusals was wrong. How much it finds depends on the model: on six commits of real work with seven known defects, one strong model named four in a single review, and another none. It runs on the Conductor's model and spends its tokens, unless you [pick another](docs/reference/configuration.md#pick-the-critics-model) or turn it off.

**OMH doesn't claim better or faster work.** In a pilot of four tasks, it took about as long as OpenCode alone and wasn't shown to do better work.

## When OMH isn't running

**Nothing is checked unless the prompt box says Conductor.** When OMH can't load, OpenCode goes on with its own `build` agent, and the footer says that a plugin failed.

- **To keep another default agent**, set `default_agent` in OpenCode's config, as in `"default_agent": "build"`. OMH gates no other agent, so pick the Conductor when you want its checks. The next time you open OpenCode, a new session runs your default again.
- **In a script**, name the agent: `opencode run --agent conductor "…"` stops with an error when OMH is missing. With no `--agent`, `build` then does the work and nothing says so.
- **Outside a git repo**: OMH does nothing there, and no error says so. After `git init`, run `opencode service restart`, then open OpenCode again.
- **After an OpenCode update**: this version loads on OpenCode 2.5 and 2.6 only, so 2.7 will need a new one first. Leave OpenCode's `update` setting at `notify`, its default: on `auto`, it installs any new release by itself. `brew upgrade` does so too, unless you run `brew pin opencode-v2`.

## Docs

- [Your first quest](docs/tutorials/first-quest.md): a tutorial of ten minutes, from the install to a checked push
- [Configuration](docs/reference/configuration.md): every option, how OMH finds and runs the check, and the known limits
- [Commands](docs/reference/commands.md): what `/ship` and `/fix-pr` do, and how to replace one
- [Files](docs/reference/files.md): what OMH writes in your repo's git directory
- [Architecture](docs/explanation/architecture.md): how it works, and why
- [All docs](docs/README.md) and the [changelog](CHANGELOG.md). To work on OMH, start from [`AGENTS.md`](AGENTS.md).

## Licence

[MIT](LICENSE)
