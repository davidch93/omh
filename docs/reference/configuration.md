# Configuration

OMH reads its options from its entry in OpenCode's `plugins` list. Keep that entry in the global `~/.config/opencode/opencode.json`:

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

Every option may be left out. Most projects need none: see [the check](#the-check) for the one thing that OMH has to know.

- **An entry in a project's config** [replaces the global one's options](../how-to/set-the-check.md#set-the-option). Left uncommitted, it can be published by the agent's `git add -A`, or bring a question at a push.
- **An object given in part keeps its other defaults.** A dotted name is a nested key, so `fix.maxRounds` is `{ "fix": { "maxRounds": 3 } }`.
- **With an unknown key or a wrong value, OMH doesn't load**, and [nothing is checked](../../README.md#when-omh-isnt-running). OpenCode's footer then says that a plugin failed, and `/plugins` shows which key is wrong. An option that OMH once had is ignored, so an upgrade never stops on it, unless ignoring it would check less.

## Options

`none` means that the option has no default.

| Option               | Default    | What it does                                                                                                                                                                                                  |
| -------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check`              | none       | The project's check command, over the one that OMH [finds or asks for](check.md#where-omh-finds-it).                                                                                                          |
| `checkMatch`         | none       | A regular expression for other commands that count as a run of the check, such as a wrapper script. It must match the whole command, and no command with a `\|`, `;`, `&`, backtick, `$(` or `sh -c` matches. |
| `checkTimeoutMs`     | `600000`   | How long a run of the check may take, in milliseconds. Past it, the run counts as failed.                                                                                                                     |
| `fix.maxRounds`      | `3`        | How many times a failing check goes back to the Conductor before OMH asks you. A failure that repeats unchanged asks sooner. Also how often the agent may [go on by itself](check.md#when-omh-runs-it).       |
| `scout.model`        | none       | The model for Scouts, as `provider/model`. Left out, it is the Conductor's. See [Models](#models).                                                                                                            |
| `flags.critic`       | `true`     | Has the Critic [review a change](critic.md) before a quest's first push, and once more after a refusal. With `false`, the check alone decides.                                                                |
| `critic.model`       | none       | The Critic's model, as `provider/model`. Left out, it is the Conductor's. See [Models](#models).                                                                                                              |
| `critic.timeoutMs`   | `900000`   | How long a review may take, in milliseconds. Past it, the check alone decides the push.                                                                                                                       |
| `critic.minors`      | `"report"` | What a review with only minor defects does: `"report"` tells you of them, and `"fix"` has the Conductor [fix them first](critic.md#have-minor-defects-fixed-first).                                           |
| `review.maxPerQuest` | `2`        | The most reviews a quest gets. With `1`, the commit after a refusal goes out on the check alone.                                                                                                              |
| `ship.patterns`      | `[]`       | More commands that ship, such as `npm publish`, held to the same rule as `git push`, `gh pr create` and `glab mr create`. A single word, such as `./deploy.sh`, counts only as a command's first.             |

## Models

Write a model as OpenCode's own config does: `provider/model`, or `provider/model#high` to set its effort level.

| Agent      | The first of these that is set                                                                      |
| ---------- | --------------------------------------------------------------------------------------------------- |
| Conductor  | `agents.conductor.model` in OpenCode's config, your OpenCode model                                  |
| Scouts     | `agents.explore.model` in OpenCode's config, `scout.model`, the Conductor's model                   |
| The Critic | `critic.model`, `agents.critic.model` in OpenCode's config, the model of the Conductor's last reply |

Scouts only read and report, so a small, fast model is enough. They are OpenCode's own `explore` agent, so `scout.model` applies wherever `explore` runs. For the Critic, a strong model pays off: [pick its model](critic.md#pick-its-model).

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

## The check

<a id="answer-omhs-question"></a><a id="write-it-alone"></a><a id="how-omh-runs-it"></a><a id="in-a-project-that-restricts-shell-commands"></a>

The check is the one command that says whether the project's work is good. Where nothing names one, OMH asks you at the first push and keeps your answer.

- [Set the check](../how-to/set-the-check.md): answer the question, share the check with your team, or allow it under your permission rules
- [The check](check.md): where OMH looks, the forms it takes, and how it runs

## The Critic

<a id="pick-the-critics-model"></a>

A second agent reads each change before a quest's first push. To go by the check alone, turn it off with `{ "flags": { "critic": false } }`. [The Critic](critic.md) says what it reads, what a defect does, and how to pick its model.

## Work in a git worktree

OMH checks the folder that the session is in, and goes with the session when it moves. [Work in a git worktree](../how-to/use-a-worktree.md) says how to move it.

## Known limits

[Known limits](known-limits.md) lists what OMH can't see or doesn't do.
