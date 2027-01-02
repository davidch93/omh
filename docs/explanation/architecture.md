# Architecture

How OMH is built, and why. This page is the overview: read it first, then the page for the part you change.

| Part                                               | Page                                     |
| -------------------------------------------------- | ---------------------------------------- |
| The path of a task: nodes, events, edges, retries  | [The quest graph](quest-graph.md)        |
| What counts as a pass, and how OMH finds the check | [Receipts](receipts.md)                  |
| How a push is held and judged                      | [The ship guard](ship-guard.md)          |
| What the Critic reads, and when                    | [Reviews](reviews.md)                    |
| What is saved, and where                           | [State on disk](state.md)                |
| What OpenCode does that OMH relies on              | [Host facts](../reference/host-facts.md) |
| What OMH may run, read, keep and send              | [Security](security.md)                  |

Paths are under `packages/core/src/` unless they name a package. "The user" runs OpenCode with OMH, "the project" is the repo they work in, and "the host" is OpenCode. The [glossary](../reference/glossary.md) defines OMH's terms.

## Principle

**Structure outside, freedom inside.**

- **Code owns the structure of a quest**: when to verify, review, try again and ask the user. No step depends on a model that remembers a rule.
- **One agent owns the work.** The Conductor works its own way, with the host's own tools and nothing from OMH. Only the Conductor ships, whoever wrote the change.
- **Reads fan out, and writes don't.** The Scouts and the Critic only read, so they can run in parallel and never conflict.
- **The project's own check is the signal.** OMH records the exit code of a run as a receipt, and doesn't grade the work itself.

## How the parts fit

```mermaid
flowchart TB
  host["<b>OpenCode</b><br/>sessions, tools, permissions"]
  adapter["<b>Adapter</b><br/>packages/opencode2"]
  features["<b>Features</b><br/>gate · ship · review · verify"]
  runner["<b>Runner</b><br/>the only writer of state"]
  table["<b>Edge table</b><br/>graph/edges.ts, pure"]
  disk[("<b>State</b><br/>omh/runs/")]

  host <-->|"hooks and calls"| adapter
  adapter <-->|"HostPort"| features
  adapter -->|"prompts and stops"| runner
  features -->|"shipped"| runner
  runner <-->|"which edge?"| table
  runner -->|"effects to run"| features
  runner -->|"saves"| disk

  classDef plain fill:#F3F1EA,stroke:#16163A,color:#16163A
  classDef core fill:#16163A,stroke:#8B8BC4,color:#F3F1EA
  class host,adapter,features,disk plain
  class runner,table core
```

One stop of the Conductor shows the loop. The adapter turns OpenCode's hook into an `idle` event. The runner reads the facts, asks the edge table for the next step, saves the new state, and then has the features carry out the effects, such as running the check.

| Component        | What it does                                                                                                                                                                    | Owner                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Conductor        | The user's main agent. OMH adds a short prompt after the host's, and takes away the host's `general` subagent, automations, and the tools that start or prompt another session. | `conductor.ts`, `packages/assets/prompts/conductor.md`   |
| Slash commands   | `/ship` and `/fix-pr`. Each sends a prompt that the user would otherwise type, so no gate treats its work in another way.                                                       | `slash-commands.ts`, `packages/assets/prompts/commands/` |
| Scouts           | OpenCode's `explore` subagent, made read-only, with one format for its report: a conclusion, evidence, gaps.                                                                    | `scouts.ts`                                              |
| Critic           | Reads what a push would publish, in a clean context, and answers through a schema-checked `submit`. Code derives the verdict.                                                   | `review/`, `packages/assets/prompts/critic.md`           |
| Graph and runner | The edge table, the pure `step`, and the runner that saves state and runs effects.                                                                                              | `graph/`, `runtime/`, `verify/`                          |
| Receipt gate     | Finds the project's check, records its runs, and runs it when no receipt matches the tree.                                                                                      | `gate/`                                                  |
| Ship guard       | Judges each push and PR command before it runs.                                                                                                                                 | `ship/`                                                  |
| Meter            | Adds up each quest's tokens and cost, for the trace. It sets no limit.                                                                                                          | `budget.ts`                                              |
| TUI part         | Shows what the Critic spent, next to OpenCode's own `$`, and OMH's question where an older host drops it.                                                                       | `packages/opencode2/src/tui.ts`                          |
| Untested notice  | Says once in a session that OMH wasn't tested on this OpenCode release.                                                                                                         | `untested.ts`                                            |
| Trace and report | One row per event, and a report that measures them.                                                                                                                             | `trace/`, `report/`                                      |
| HostPort         | The one interface for every host call, in OMH's words, with an in-memory fake for tests.                                                                                        | `host/`, `packages/opencode2/`                           |

## Agents

| Role       | Agent id                  | Display name                      | Writes                                   |
| ---------- | ------------------------- | --------------------------------- | ---------------------------------------- |
| Conductor  | `conductor`               | Headmaster Dumbledore — Conductor | the project                              |
| Critic     | `critic`                  | Professor Snape — Critic          | nothing                                  |
| Scout      | `explore`, the host's own | Hermione Granger — Scout          | nothing                                  |
| Plan agent | `plan`, the host's own    | the host's own                    | its plan file, but its shell is not held |

- **Only the user reads a character's name.** With a display name in its instructions, a model takes the persona for its own role. So a label or a question says `Professor Snape (Critic)`, and any text that a model reads says `the Critic`. A question about a push has both readers, so OMH words it once for each.
- **The Conductor is the default agent**, since no gate watches any other. The host applies the user's `default_agent` after OMH's, so their choice wins.
- **OMH leaves `build` as it is.** The user can then always work without OMH, and the prompt box says which of the two they have.
- **Planning is OpenCode's.** OMH adds nothing to the plan agent and reads no plan file. A prompt to that agent starts a quest at `plan`, and the user's first prompt to the Conductor approves the plan. The quest keeps both prompts, so the Critic gets the task as the user gave it.

## Invariants

These hold for every change. [`AGENTS.md`](../../AGENTS.md) lists them as instructions. This section says why each one holds, and what enforces it.

### 1. Only the Conductor edits and ships

> Of OMH's agents, only the Conductor edits the user's project. It may start Scouts and the user's own subagents, and only the Conductor ships. The plan agent's edit tools write only its plan file. Every helper is read-only through host permissions, or through a code check on helper sessions where permissions fall short, never through its prompt.

**Why:** OMH fans out reads alone, so nothing that it starts needs a merge. A prompt asks, and a permission holds.

**The user's own subagents** are there because the user wants them used, so the Conductor may start any but `general`, which edits and which a model picks by itself. A subagent works in the same folder, so its work is in the tree that a stop checks and in the commit that a push sends. Only what leaves the machine from its own session would pass unseen. So the ship guard refuses its push, and the Conductor's hook refuses its automations and its calls to other sessions. Both go by the agent at the top of the chain, and refuse when the host can't tell which that is.

#### What holds a helper to reading

- **OMH's rules win over the project's.** On the host, a project's rules beat an agent's, and a session's beat both. So the adapter applies the rules of each agent that OMH registers or changes once more, in the host's `permission.evaluate` hook.
- **Some calls reach no permission check**, so the adapter refuses them in the tool hook: a background shell, a shell line that is more than plain commands, and a script (`execute`) or a tool that the agent's own rules leave nothing to use.
- **The user's denies hold too.** The Critic's rules sit on its own session, which would lift them. So for each call that those rules allow, the adapter has the host judge it again as the parent's session. A rule that says `ask` denies nothing there, since nobody could answer.
- **The Critic may not `read` a `.env` file.** OpenCode asks the user before that, and a review starts with no user there. For `read`, OMH denies the names that OpenCode asks about and no others: a longer list of secret files would never be complete. The shell has [patterns of its own](security.md#a-file-with-a-secret).
- **A shell leaves the project no further than `read` does.** The host's shell tool doesn't ask about a path that a command names. So the adapter asks for `external_directory` itself, for each path outside the project. A link in the project that leads out is followed unasked, as `read` does.

### 2. The Conductor gets no OMH tools and no rule prose

> Anything that must hold every time is code: an edge, an edge guard, or a hook such as the ship guard.

**Why:** a rule in a prompt holds most of the time, and code holds every time.

The Conductor's limits are the host's own permissions and one hook, which refuses two kinds of call. It may not create an automation or set a project's setup script, because the host runs that command later with no tool hook. It may not start or prompt another session with the host's tools, because that session can run `build`, which no gate watches. `opencode` in its shell isn't refused: a user may want [one agent to lead several](../how-to/use-a-worktree.md#let-one-agent-lead-several-sessions), and OMH leads none itself. Tests hold the prompt's size and wording, and that OMH registers no tool for it.

### 3. Routing happens only in the edge table

> A feature dispatches an event and never sets the node. The effects that the table declares run only in the runner.

**Why:** control flow spread across hook handlers drifts away from the table, and then the table and the trace stop telling the truth. [The quest graph](quest-graph.md) has the table, and each edge has its own test.

### 4. A receipt is an exit code that the host reported for the exact tree

> An agent's claim never counts.

**Why:** an agent can report a pass on a tree that has changed since, or on a piped run whose exit code belongs to `tail`. [Receipts](receipts.md) says which runs count.

### 5. Every loop has a cap and an exit

> Every optional edge has a flag, and the graph stays well-formed with any flag off.

**Why:** unbounded loops and dead ends are the classic bugs of a state machine. The caps are the fix rounds, as many times that work goes on from `ready` or [after `done`](quest-graph.md#work-after-done), and `review.maxPerQuest`. A `prompted` edge needs the user each time, and an `interrupted` one needs them or a restart. No edge guard waits for a shell that may never end, with two exceptions, and neither holds a push:

- **The Conductor's own run of the check.** In watch mode, it can hold every stop.
- **A shell that a subagent left running**, but from OpenCode 2.7 on not one with `persistent: true`. The subagent's report [is still to come](quest-graph.md#when-a-stop-counts) until it ends.

No edge has a flag today. The one flag, `critic`, turns off a review that the ship guard runs, which is no node and no edge.
