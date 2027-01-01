<h1 align="center">
  <img src=".github/assets/hero.svg" width="100%" alt="OMH: No proof, no push.">
</h1>

<p align="center">
  <strong>Your coding agent says it's done. OMH makes it prove it.</strong>
</p>

<p align="center">
  OMH is an OpenCode 2 plugin that holds your agent's <code>git push</code> until your own check has passed on that exact commit, or you say yes. Before the push, a second agent reads the change too.
</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="docs/tutorials/first-quest.md">Ten-minute tutorial</a> ·
  <a href="docs/explanation/architecture.md">How it works</a> ·
  <a href="docs/explanation/security.md">Security</a>
</p>

<p align="center">
  <img src=".github/assets/demo.svg" width="100%" alt="An example. Tests green, bug real, push held: npm test passes on commit 3f2a1b9, but the Critic finds a blocking defect in src/upload.ts, where a failed upload reports success. Fixed, proven, pushed: the next commit, 8c41d07, passes both.">
</p>
<p align="center"><sub>An example session, shortened.</sub></p>

## "Done, all tests pass" is a claim

OMH wants the exit code. It is code that stands between the agent and your remote, not a line in a prompt that a model can forget.

<p align="center">
  <img src=".github/assets/flow.svg" width="100%" alt="How OMH works. You give the Conductor a task, and it does the work. Then OMH holds the push: your check has to pass on that exact commit, and before the push the Critic reads the change. A failure or a defect to fix goes back to the Conductor with the reason. If the check still fails after 3 rounds, or a blocking defect is left unfixed, OMH asks you. The change is pushed with that proof, or with your yes.">
</p>

- **Your check, on the exact commit.** OMH uses the command your project already has, such as `npm test`, and records its exit code for those exact files. Change a line, and the old pass no longer counts.
- **A second reader.** The Critic, an agent that can only read, goes through the change before the push. A defect sends the work back, with the reason.
- **You, when only you can decide.** A check that still fails after 3 rounds, or a blocking defect the agent didn't fix, becomes a question to you. Every loop has an end.

## Install

```sh
opencode plugin add "github:davidch93/omh#stable"
```

This adds OMH to your global OpenCode config. You need git and OpenCode 2.5, 2.6 or 2.7, from 2.5.1 on: `opencode --version` says which you have. Homebrew's `opencode-v2` installs it as `opencode`, and npm's `@opencode/cli` as both `opencode` and `opencode2`.

Then open any git repo in OpenCode:

1. **The prompt box says Conductor.** That is OMH's agent, and you didn't have to pick it.
2. **Give it a task**, then type `/ship`.
3. **At the first push, OMH asks which command checks the project**, unless its `AGENTS.md` names one. Type the one that runs what your CI runs. OMH keeps your answer for that repo, and from then on [runs that command](docs/reference/check.md) at each push, and when the agent stops with changes.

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

**Give the Critic a second model.** It reads each change on the model you work on, unless [`critic.model`](docs/reference/critic.md#pick-its-model) names another.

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

**If the `plugins` entry in your config names a version**, as in `#v<version>`, OMH stays on that version. To upgrade, change it to `#stable` by hand. Don't run `plugin add` for that: it adds a second entry, and OpenCode keeps running the old version.

</details>

## A day's work

| When                                                        | You type                                            |
| ----------------------------------------------------------- | --------------------------------------------------- |
| There is something to do                                    | the task, or "fix issue 42 and open a pull request" |
| The work is good                                            | `/ship`                                             |
| The pull request has comments, a failed check or a conflict | `/fix-pr`                                           |

[The two commands](docs/reference/commands.md) come with OMH, and what you type after one goes with it, as in `/ship for issue 42`.

## How it works

OMH takes the work through one graph, declared in code. The Conductor does the work its own way. Each time it stops with changes, OMH makes sure your check passed on exactly those files. [The quest graph](docs/explanation/quest-graph.md) shows every step and what leads to it.

Three agents, each with a character's name beside its role. OpenCode's agent picker and your config go by the id:

| Who                               | What it does                                                                              | Agent id                  |
| --------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------- |
| Headmaster Dumbledore (Conductor) | does the work, can hand a part to a subagent of your own, and is the only one that pushes | `conductor`               |
| Professor Snape (Critic)          | reads your change before the push                                                         | `critic`                  |
| Hermione Granger (Scout)          | looks things up for the Conductor, and only reads                                         | `explore`, OpenCode's own |

## What you can count on

**A `git push` by the Conductor goes out only if your project's check passed on that commit, or you said yes.**

That is one check: any other that your `AGENTS.md` asks for is up to the agent. Once you have told OMH that a project has no check, its pushes go out on the Critic's review alone. OMH reads the agent's commands, so it can't see a push inside a shell script. The guarantee is only as good as your check.

**The Critic finds what a check can't, but not everything.** It [reads each change](docs/reference/critic.md) before the push, up to three times in a task, and refuses the push over a blocking defect. In the later part of a field trial, 48 tasks in three private repos, it refused four pushes, each over a real defect, while OMH's own run of the check found none. In the earlier part, one of its three refusals was wrong. How much it finds depends on the model: on six commits of real work with seven known defects, one strong model named four in a single review, and another none. It runs on the Conductor's model and spends its tokens, unless you [pick another](docs/reference/critic.md#pick-its-model) or turn it off.

**OMH doesn't claim better or faster work.** In a pilot of four tasks, it took about as long as OpenCode alone and wasn't shown to do better work.

## When OMH isn't running

**Nothing is checked unless the prompt box says Conductor.** When OMH can't load, OpenCode goes on with its own `build` agent, and the footer says that a plugin failed.

- **To keep another default agent**, set `default_agent` in OpenCode's config, as in `"default_agent": "build"`. OMH gates no other agent, so pick the Conductor when you want its checks. The next time you open OpenCode, a new session runs your default again.
- **After `opencode --prompt "…"`**: the session can be on `build` though OMH is there. [Load the folder first](docs/how-to/use-a-worktree.md#let-one-agent-lead-several-sessions).
- **In a script**, name the agent: `opencode run --agent conductor "…"` stops with an error when OMH is missing. With no `--agent`, `build` then does the work and nothing says so. `opencode run` prints no notice of OMH's, so it doesn't say when OMH is untested on your OpenCode either.
- **Outside a git repo**: OMH does nothing there, and no error says so. After `git init`, run `opencode service restart`, then open OpenCode again.
- **After an OpenCode update**: this version is tested on OpenCode 2.5, 2.6 and 2.7. On a later 2.x, it loads and still checks, but it may miss a push. Each session then starts with `OMH ! not tested on OpenCode 2.8.0`, or whichever release you have, until you [upgrade](#upgrade) to an OMH that is tested there. It doesn't load on OpenCode 3. Leave OpenCode's `update` setting at `notify`, its default: on `auto`, it installs any new release by itself. `brew upgrade` does so too, unless you run `brew pin opencode-v2`.

## Docs

- [Your first quest](docs/tutorials/first-quest.md): a tutorial of ten minutes, from the install to a checked push
- [Set the check](docs/how-to/set-the-check.md): tell OMH which command checks your project
- [Configuration](docs/reference/configuration.md): every option, and the models
- [The Critic](docs/reference/critic.md): what it reads, and how to pick its model
- [Known limits](docs/reference/known-limits.md): what OMH can't see or doesn't do
- [Commands](docs/reference/commands.md): what `/ship` and `/fix-pr` do, and how to replace one
- [Files](docs/reference/files.md): what OMH writes in your repo's git directory
- [Architecture](docs/explanation/architecture.md): how it works, and why
- [All docs](docs/README.md), by what you want to do, and the [changelog](CHANGELOG.md)

**A bug, an idea, a question, or want to help?** [Contributing](CONTRIBUTING.md) says how. A vulnerability goes [in private](SECURITY.md).

## Licence

[MIT](LICENSE)
