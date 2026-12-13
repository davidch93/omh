# Architecture

This page explains how OMH v0 is built, and why. It is the in-repo record of the decisions in the v0 epic (#1) and the scaffold spec (#2). The [glossary](../reference/glossary.md) defines its terms, such as quest, receipt and depth.

Most files named here do not exist yet. Each is reserved for the issue beside it, and that issue is the spec until its PR lands. Paths are under `packages/core/src/` unless they name a package.

## 1. Principle

Structure outside, freedom inside. Code owns the structure of a quest: when to verify, when to review, when to try again and when to ask you. One agent, the Conductor, owns the work, with the host's own tools and nothing from OMH. There is one writer, so edits never conflict. Code routes the edges between phases, and only at the moments the Conductor stops, so no step depends on a model remembering a rule. Reads fan out to read-only helpers, the Scouts and the Critic, which can run in parallel because they cannot conflict. The project's own check, the command its CI runs, is the signal: OMH records the Conductor's run of it as a receipt instead of grading the work itself.

## 2. The graph

```mermaid
flowchart LR
  intent(["intent"]) --> build
  intent -.->|deep| plan["plan · OpenCode plan agent"]
  plan -->|"you switch to the Conductor = approved"| build
  build["build · Conductor, the only writer"] -->|"stops, tree changed"| verify
  build -->|"stops, no change"| done
  verify{{"verify · check ∥ Critic, then join"}} -->|"green, plan steps left"| build
  verify -->|green| ready(["ready · you push"])
  verify -->|"red · ≤ 3 rounds, stops on no progress"| build
  verify -.->|"cap spent · flag: escalate"| diagnose["diagnose · Critic, read-only"]
  diagnose -.->|"one more fix"| build
  verify -->|"still red"| ask(["ask you"])
  diagnose -.->|"diagnosis failed"| ask
  build -.->|"budget spent · flag: budget"| ask
  verify -.->|"budget spent · flag: budget"| ask
  diagnose -.->|"budget spent · flag: budget"| ask
  ask -->|answered| build
  ask -->|"stop"| done
  ready -->|edited| build
  ready -->|shipped| done(["done"])
```

`intent` is the first prompt of a quest. Rounded nodes wait for you, and `verify` is the one parallel node. Dashed edges are optional paths: deep work, and the edges behind the `escalate` and `budget` flags. This drawing is made by hand. From #13 on, `graph/__snapshots__/graph.mmd` is generated from the edge table, and where the two differ, the snapshot is right.

All routing lives in one table, `graph/edges.ts` (#12), which the runtime, the tests, the trace and `/map` all read. The runtime is a pure reducer, `step(state, event, facts) → { state, effects }`. It takes the first edge whose edge guard passes and returns the effects to run, as data. The runner (`runtime/runner.ts`, #15) executes them, and it is the only writer of state. Because `step` is pure, each edge has its own unit test and a quest can be replayed from the trace. Because effects are declared on the edge taken, each notice matches the route the quest actually took. `step` needs facts about the world, such as the tree hash or whether a question is open. These are computed before it runs (`verify/facts.ts`, #21), so it stays pure.

### Nodes

| Node       | Kind                                              | On entry                                                       | Leaves on                                 |
| ---------- | ------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------- |
| `plan`     | agent: OpenCode's plan agent, which waits for you | none                                                           | `approved`                                |
| `build`    | agent: the Conductor                              | none                                                           | `idle`, `budget`                          |
| `verify`   | code                                              | runs the check and, when a review is due, the Critic, together | `joined`, `budget`                        |
| `diagnose` | code                                              | runs the Critic in diagnose mode                               | `joined`, `budget`                        |
| `ready`    | human                                             | none                                                           | `edited`, `shipped`                       |
| `ask`      | human                                             | none                                                           | `answered`                                |
| `done`     | human: the quest is over                          | none                                                           | none: your next prompt starts a new quest |

A review is due when the diff needs one, every plan step is ticked, and no review covers the current tree (section 4). Only the code nodes have entry effects. Notices and questions belong to edges, so each one matches the route taken.

### Events

| Event      | Raised by                                                                                                 |
| ---------- | --------------------------------------------------------------------------------------------------------- |
| `approved` | you, when you prompt the Conductor while the quest is at `plan` (#15). The plan file is read first (#29). |
| `idle`     | the host, when the Conductor stops (#15)                                                                  |
| `joined`   | the `verify` or `diagnose` effect, when it finishes (#21, #22)                                            |
| `edited`   | an edit while the quest is at `ready`, or a stop after the tree changed since `ready` (#15)               |
| `shipped`  | a push or PR command that exits 0 (#19)                                                                   |
| `answered` | your answer to a question from OMH (#15)                                                                  |
| `budget`   | the Time-Turner, at 100% of a limit (#26)                                                                 |

### Edges

Within one node and event, the first edge whose condition holds wins. With no match the quest stays where it is, so a second `idle` that arrives while `verify` runs does nothing.

| From       | On         | When                                              | To         | Flag or bound   | Effects                          |
| ---------- | ---------- | ------------------------------------------------- | ---------- | --------------- | -------------------------------- |
| `plan`     | `approved` |                                                   | `build`    |                 | pin the plan, if one was written |
| `build`    | `budget`   |                                                   | `ask`      | flag `budget`   | ask about the budget             |
| `build`    | `idle`     | tree changed, no open question, no active `/goal` | `verify`   |                 |                                  |
| `build`    | `idle`     | tree unchanged, no open question                  | `done`     |                 |                                  |
| `verify`   | `budget`   |                                                   | `ask`      | flag `budget`   | ask about the budget             |
| `verify`   | `joined`   | green, plan steps left                            | `build`    | bound: steps    | notice `step`                    |
| `verify`   | `joined`   | green                                             | `ready`    |                 | notice `green`                   |
| `verify`   | `joined`   | red, rounds left, progress made                   | `build`    | bound: fix      | notice `red`                     |
| `verify`   | `joined`   | not yet diagnosed                                 | `diagnose` | flag `escalate` | notice `diagnosing`              |
| `verify`   | `joined`   |                                                   | `ask`      |                 | ask about the failure            |
| `diagnose` | `budget`   |                                                   | `ask`      | flag `budget`   | ask about the budget             |
| `diagnose` | `joined`   | the diagnosis failed                              | `ask`      |                 | ask about the failure            |
| `diagnose` | `joined`   |                                                   | `build`    | bound: diagnose | notice `diagnosis`               |
| `ready`    | `edited`   |                                                   | `build`    |                 |                                  |
| `ready`    | `shipped`  |                                                   | `done`     |                 |                                  |
| `ask`      | `answered` | you chose to stop                                 | `done`     |                 |                                  |
| `ask`      | `answered` |                                                   | `build`    |                 |                                  |

Green means the check did not fail and the Critic asked for no fix. A project with no check is not a failure here: the ship guard asks you before an unverified push.

`idle` fires at every stop, including a turn that ends on a question. So `build → verify` waits while a question or form is open, or while a `/goal` runs, and the Conductor's prompt asks it to use the question tool rather than end a turn with a question (#6, #23).

#13 checks the table in CI. Every node is reachable, `done` is reachable from every node, `verify` and `diagnose` always leave, every edge from a code node back to `build` is bounded, and the human nodes never move on `idle`. All of it must also hold with each flag off.

## 3. Components

### Agents

| Role       | Agent id                  | Display name                      | Registered by                                        | Writes                          |
| ---------- | ------------------------- | --------------------------------- | ---------------------------------------------------- | ------------------------------- |
| Conductor  | `conductor`               | Headmaster Dumbledore — Conductor | `conductor.ts` (#23)                                 | the project, as its only writer |
| Critic     | `critic`                  | Professor Snape — Critic          | `review/critic.ts` (#20)                             | nothing                         |
| Scout      | `explore`, the host's own | Hermione Granger — Scout          | `scouts.ts`, which transforms it (#23)               | nothing                         |
| Plan agent | `plan`, the host's own    | the host's own                    | `plan/skill.ts`, which adds the planning skill (#29) | only its plan file              |

Each id is a constant in `host/types.ts` (#4). Each display name comes from the cast in `packages/assets/src/cast.ts`, keyed by role. A persona never appears in an id, a file name or a prompt, because ids appear in `@mentions`, the subagent tool and your config.

### Who does what

| Component                      | What it does                                                                                                                                                                            | Owner                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Conductor                      | Your primary agent. It works its own way with the host's tools and permissions, and gets a short prompt from OMH and nothing else.                                                      | `conductor.ts`, `packages/assets/prompts/conductor.md` (#23)                                           |
| Scouts                         | OpenCode's `explore` subagent, narrowed to a cheap model and one return format: a conclusion, `path:line` anchors, then gaps. Their findings go on the card.                            | `scouts.ts` (#23)                                                                                      |
| Critic                         | One clean-context, read-only pass over a diff that needs review, beside the check. It answers through a schema-checked `submit`, and code derives the verdict. Diagnose mode reuses it. | `review/critic.ts`, `review/checklist.ts`, `review/diagnose.ts`, `packages/assets/prompts/` (#20, #22) |
| Plan agent                     | OpenCode's own planner, with OMH's planning skill. Switching to the Conductor approves the plan, which OMH pins. OMH reads the Conductor's `- [x]` ticks at each stop.                  | `plan/`, `packages/assets/skills/omh-planning/SKILL.md` (#29, #30)                                     |
| Graph and state                | The edge table, the pure `step`, its checks and Mermaid export. The runner that executes effects and alone writes state. The facts, effect and notices around `verify`.                 | `graph/`, `runtime/`, `verify/` (#10, #12, #13, #15, #21)                                              |
| Receipt gate (Prior Incantato) | Resolves the project's check and records each run of it as a receipt. It runs the check itself only when no receipt matches the tree. The ship guard refuses a push without one.        | `gate/check.ts`, `gate/receipts.ts`, `gate/ship.ts` (#16, #19)                                         |
| Diff guards                    | Pure reads of the diff that raise a guard flag when tests are deleted or skipped, assertions weakened, a threshold lowered or a gate file edited. A flag never blocks.                  | `gate/diff-guards.ts` (#18)                                                                            |
| Sorting Hat                    | Decides whether the diff is small, whether it needs review and whether a review still covers it. It sets the depth, nudges a wide change toward planning, and owns `/review`.           | `review/triage.ts` (#17)                                                                               |
| Obliviate                      | Masks stale tool output and reasoning in each request, in batches, so the prompt cache holds.                                                                                           | `context/mask.ts` (#24)                                                                                |
| Quest card                     | The quest's state rendered by code, with your ask verbatim, written into a pinned entry at each compaction.                                                                             | `context/card.ts` (#25)                                                                                |
| Time-Turner                    | Meters tokens, cost and time on the host's usage events. It warns at 80% and interrupts at 100%.                                                                                        | `budget.ts` (#26)                                                                                      |
| Trace and `/map`               | One trace row per transition, receipt, refusal, review and budget event. `/map` draws the graph with the live node, and `omh:report` measures the trace against the v0 targets.         | `trace.ts`, `map.ts`, `report.ts` (#14, #27, #28)                                                      |
| HostPort                       | The one interface for every host call, in OMH's words, with an in-memory fake for tests. The adapter implements it on OpenCode 2.                                                       | `host/`, `packages/opencode2/` (#4, #9)                                                                |
| PR summary                     | Appends the ask, plan, receipt and review to the description of a PR the Conductor opens.                                                                                               | `gate/pr-summary.ts` (#31)                                                                             |

## 4. Depths

The depth comes from the diff that exists, not from a guess at the request. You or the model can raise it, never lower it.

| Depth    | When                                                                    | What `verify` runs                                                                       |
| -------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Direct   | the diff is small, and no plan was approved                             | the check, usually a receipt already witnessed, so no extra run                          |
| Standard | the diff is not small, you asked for `/review`, or the plan nudge fired | the check and the Critic, in parallel                                                    |
| Deep     | a plan was approved                                                     | the check after each step, and the Critic once every step is ticked, if review is needed |

A small diff has at most 3 files and 100 lines, added plus deleted, against the base. It touches no risk path and raises no guard flag. All of it is config: `small`, `riskPaths` and `guards` (`config.ts`, #10). With no plan, a diff of more than 8 files across at least 2 top-level directories gets one notice suggesting the plan agent, and needs review.

**A review covers a tree, plus a small change after it.** While the `critic` flag is on, review is needed when the diff is not small, or after `/review`. A review counts for the tree it read, and for any later tree whose change since that one is small. So a `fix` verdict followed by a small fix goes back through the check only. A larger change runs the Critic again, at most `review.maxPerQuest` (2) times per quest. Past that, the ship guard asks you.

Why a tree: `idle` fires at every stop, including a question halfway through the work. Under "one review per quest", that review could land on half a diff, and the rest would ship unreviewed. Tying each review to a tree closes the hole, and the small-change allowance keeps a one-line fix from costing a second review.

## 5. Escalation ladder

A red `verify` sends the Conductor back with one notice. It carries the check's failing output and the Critic's blocking defects, so one round answers both.

1. **Fix rounds**, at most `fix.maxRounds` (3). Each needs progress: if the failure repeats, the remaining rounds are skipped. A failure is compared by its signature, the last lines of the check's output with durations, hashes and numbers stripped, or the blocking defects when only the Critic is red.
2. **One diagnosis**, behind the `escalate` flag. The Critic reads the failing output, the open defects and the diff in a fresh context, and returns the root cause and the smallest fix. The Conductor gets one more attempt.
3. **You.** The next red, or a diagnosis that failed, asks you, with the last failure as evidence. You choose to continue, back at `build`, or to stop.

With the defaults that is three fix rounds, then the fourth red goes to `diagnose`, one more fix follows, and the next red asks you. Every green resets the count, so each red streak gets its own ladder. With `escalate` off, a spent cap goes straight to you.

The Time-Turner sits above the ladder and caps the whole quest. At 80% of its token, cost or time budget it warns the Conductor once. At 100% it interrupts the session and asks you to extend the budget by half, or to stop.

Why a ladder: a failure that repeats unchanged is not converging, and more rounds of the same writer spend time without progress. A separate read of the cause is the cheaper next step, and you are the last resort, not the first.

## 6. State on disk

| Path                                       | Holds                                                                                   | Written by               |
| ------------------------------------------ | --------------------------------------------------------------------------------------- | ------------------------ |
| `<git-common-dir>/omh/runs/<session>.json` | the session's quest state, saved at every transition                                    | `runtime/store.ts` (#10) |
| `<git-common-dir>/omh/events.jsonl`        | the trace: one row per transition, receipt, refusal, review, budget event and quest end | `trace.ts` (#14)         |
| `<git-common-dir>/omh/debug.log`           | one line per host hook, only with `OMH_DEBUG=1`                                         | the adapter's entry (#9) |

`<git-common-dir>` is what `git rev-parse --path-format=absolute --git-common-dir` prints. `docs/reference/files.md` (#32) will list each file in full.

- **Why the common dir**: in a linked worktree `.git` is a file, so a literal `.git/omh/` breaks. The common dir is one place shared by every worktree of the repo.
- **Why outside the work tree**: state never shows in a diff, a tree hash or a commit. **Nothing is committed to the project**: no specs, plans or memory. The durable record goes in the PR description instead (#31).
- **Why at every transition**: a quest resumes after a restart, and the bench can replay it. Writes are atomic (a temp file, fsync, then rename). State carries a version `v`, and a file with an unknown one is set aside as `*.v<N>.bak` while a fresh state starts, so an upgrade never fails on old state.
- **Why append-only rows**: the trace is a log, not a database. Each row is capped at 4 KB, so concurrent sessions never interleave a line.

The plan file belongs to OpenCode's plan agent, not to OMH. If it sits in the work tree, OMH leaves it out of the tree hash and the diffs, and the pinned plan tells the Conductor not to commit it.

## 7. Invariants

These hold for every change. [`AGENTS.md`](../../AGENTS.md) lists them as instructions, on top of its rules, such as the runner being the only writer of state. This section says why each one holds and what enforces it.

1. **Only the Conductor edits the project.** The plan agent writes only its plan file. Every helper is read-only through host permissions, or through a code check on helper sessions where permissions fall short (#8, #20), never through its prompt.

   Why: one writer means no merges and no conflicting edits, which is what makes fanning out reads safe. A prompt asks, and a permission holds.

2. **The Conductor gets no OMH tools and no rule prose.** Anything that must hold every time is an edge or a guard in code.

   Why: 4.13 ran its process through a 16.9 KB orchestrator prompt and a shell guard that refused 5.6% of shell calls in the field. A rule in a prompt holds most of the time, and an edge in code holds every time. #23 tests the prompt's size and wording, and that OMH registers no tool.

3. **Routing happens only in `graph/edges.ts`.** Edge guards are pure, and effects run only in the runner.

   Why: control flow spread across hook handlers drifts away from the table, and then the table, the trace and `/map` stop telling the truth. `AGENTS.md` rule 3 keeps `graph/` pure, rule 4 keeps state writes in the runner, and #12 tests every edge.

4. **A receipt is an exit code reported by the host for the exact tree.** An agent's claim never counts.

   Why: an agent can report a pass on a tree that has changed since, or on a piped run whose exit code belongs to `tail`. So a receipt needs the host's exit code, an unpiped run of the check, and the tree hashed after the run. The ship guard checks the tree of the commit being pushed, `HEAD^{tree}` (#16, #19).

5. **Every loop has a cap and an exit. Every optional edge has a flag, and the graph stays well-formed with any flag off.**

   Why: unbounded loops and dead ends are the classic state-machine bugs, and switching off a flag for an ablation must not strand a quest. The caps are the fix rounds, the one diagnosis, `plan.maxStopsPerStep`, `review.maxPerQuest` and the budget. `graph/validate.ts` checks every flag combination in CI (#13).
