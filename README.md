<!-- logo: rebrand pending -->

# OMH

OMH is an OpenCode 2 plugin that takes a coding agent's work through one graph, declared in code. One agent, the Conductor, does the work its own way, and can send read-only Scouts to look things up, or hand a part to a subagent of your own. Each time it stops with changes, OMH makes sure your project's check passed on exactly those files. If the check fails, the work goes back with the failure. If it keeps failing, OMH asks you. Before the first push, a second agent, the Critic, reads the change.

```mermaid
flowchart LR
  prompt(["your prompt"]) --> build["build · the Conductor"]
  build -->|"stops with changes"| verify{{"verify · your check"}}
  verify -->|"fails · at most 3 rounds"| build
  verify -->|"still fails"| ask(["OMH asks you"])
  ask -->|"keep fixing"| build
  verify -->|passes| ready(["ready · you ask for a push"])
  ready -->|"the Critic refuses the push"| build
  ready -->|pushed| done(["done"])
```

Each agent has a character's name beside its role, as in `OMH ✓ Professor Snape (Critic) read 3f2a1b9 and found …`. OpenCode's agent picker and your config go by its id:

| Who                               | What it does                                      | Agent id                  |
| --------------------------------- | ------------------------------------------------- | ------------------------- |
| Headmaster Dumbledore (Conductor) | does the work, and is the only one that pushes    | `conductor`               |
| Professor Snape (Critic)          | reads your change before a task's first push      | `critic`                  |
| Hermione Granger (Scout)          | looks things up for the Conductor, and only reads | `explore`, OpenCode's own |

## What it guarantees

**A `git push` by the Conductor goes out only if your project's check passed on that commit, or you said yes.**

That is one check: any other that your `AGENTS.md` asks for is up to the agent. Once you have told OMH that a project has no check, its pushes go out on the Critic's review alone. OMH reads the agent's commands, so it can't see a push inside a shell script.

**What it doesn't claim:** better or faster work. In a pilot of four tasks, OMH took about as long as OpenCode alone and wasn't shown to do better work. The guarantee is only as good as your check.

**The Critic finds what a check can't, but not everything.** It [reads each change](docs/reference/configuration.md#the-critic) before a task's first push, and refuses the push over a blocking defect. In the later part of a field trial, 48 tasks in three private repos, it refused four pushes, each over a real defect, while OMH's own run of the check found none. In the earlier part, one of its three refusals was wrong. How much it finds depends on the model: on six commits of real work with seven known defects, one strong model named four in a single review, and another none. It runs on the Conductor's model and spends its tokens, unless you [pick another](docs/reference/configuration.md#pick-the-critics-model) or turn it off.

## Install

You need git and OpenCode 2.5 or 2.6, from 2.5.1 on: `opencode --version` says which you have. Homebrew's `opencode-v2` installs it as `opencode`, and npm's `@opencode/cli` as both `opencode` and `opencode2`.

OMH runs inside OpenCode, with all the rights of your account: [what it runs, reads, keeps and sends](docs/explanation/security.md).

Add the plugin to your global OpenCode config:

```sh
opencode plugin add "github:davidch93/omh#stable"
```

In a git repo, a new session then runs the Conductor, and the prompt box says so.

**If your OpenCode config sets anything under `agents.build`**, such as a model or a permission rule, copy it to `agents.conductor`: [the Conductor doesn't get it](docs/reference/configuration.md#opencodes-settings-for-the-conductor) otherwise.

**Your projects need no setup.** At the first push in a repo where nothing names a check, OMH asks you which command checks the project. Type one that runs what your CI runs: OMH keeps your answer for that repo, and [runs that command](docs/reference/configuration.md#the-check) at each stop and push from then on.

**To share the check with your team**, and to have it from the first task on, name it in the project's `AGENTS.md`. Join several commands with `&&`, or put them in a script: OMH takes no check from a list.

````md
## Checks

```sh
npm run check
```
````

The line `OMH ✓ <command> passed` at the end of a task shows which check OMH took.

**Optional: a second model for the Critic.** It reads each change on the model you work on, unless [`critic.model`](docs/reference/configuration.md#pick-the-critics-model) names another.

### Upgrade

In the folder of a project that you have open in OpenCode, run:

```sh
opencode plugin update
```

It updates your other plugins too. To upgrade OMH alone, name it: `opencode plugin update "github:davidch93/omh#stable"`. In a folder that OpenCode hasn't loaded yet, the first can say `No plugin updates available` when there is one, and the second `Plugin is not configured`: open the project in OpenCode, then run it again.

OMH never upgrades by itself: `/plugins` says `update available` when there is a new release, and the [changelog](CHANGELOG.md) says what is in it.

**If the `plugins` entry in your config names a version**, as in `#v0.2.0`, OMH stays on that version. To upgrade, change it to `#stable` by hand. Don't run `plugin add` for that: it adds a second entry, and OpenCode keeps running the old version.

## A day's work

| When                                                        | You type                                            |
| ----------------------------------------------------------- | --------------------------------------------------- |
| There is something to do                                    | the task, or "fix issue 42 and open a pull request" |
| The work is good                                            | `/ship`                                             |
| The pull request has comments, a failed check or a conflict | `/fix-pr`                                           |

[The two commands](docs/reference/commands.md) come with OMH, and what you type after one goes with it, as in `/ship for issue 42`.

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
