# The quest graph

A quest is one task in a session, from its first prompt to `done`. [Work after `done`](#work-after-done) goes on in a next quest. This page shows the path it takes, and why each rule on that path is there.

```mermaid
flowchart TB
  prompt(["your prompt"]) ==> build
  build["<b>build</b><br/>the Conductor works"]
  verify["<b>verify</b><br/>did the check pass?"]
  ready(["<b>ready</b><br/>the check didn't fail"])
  ask(["<b>ask</b><br/>OMH asks you"])
  done(["<b>done</b>"])

  build ==>|"stops with changes"| verify
  verify ==>|"green"| ready
  ready ==>|"pushed"| done

  verify -->|"red, rounds left"| build
  verify -->|"you type"| build
  verify -->|"still red"| ask
  ask -->|"keep fixing"| build
  ask -->|"stop here"| done

  classDef step fill:#F3F1EA,stroke:#16163A,color:#16163A
  classDef proof fill:#FFB224,stroke:#16163A,color:#16163A
  classDef held fill:#FF8A7A,stroke:#16163A,color:#16163A
  class prompt,build,verify,done step
  class ready proof
  class ask held
```

The thick line is the path of a task that goes well. Gold means that the check didn't fail, and coral means that OMH waits for your decision. The drawing leaves out the node `plan` and the short cuts, such as a quest that changes nothing. The [edge table](#edges) has every move from node to node, and where the two differ, the table is right.

**The Critic is not in the graph.** The [ship guard](ship-guard.md) runs its reviews while it holds a push, so they add no node and no edge.

## How a step runs

All routing lives in one table, `graph/edges.ts`, which the runtime, the tests and the trace all read.

1. **An event arrives** with the facts that its edges read, such as the tree hash. They are computed first (`verify/facts.ts`), so the next step stays pure.
2. **`step(state, event, config)` picks the edge**: the first one whose edge guard passes. With no match, the quest stays where it is.
3. **The runner saves the new state**, then runs the edge's effects (`runtime/effects.ts`). It is the only writer of state, and it queues each session's updates, so none overwrites another.

Because `step` is pure, each edge has a unit test. Because each effect is declared on an edge, the table holds them all, and the trace can name the edge behind every move.

## Nodes

| Node     | Who acts                                                                | Leaves on                           |
| -------- | ----------------------------------------------------------------------- | ----------------------------------- |
| `plan`   | OpenCode's plan agent, then the user                                    | `approved`                          |
| `build`  | the Conductor                                                           | `idle`                              |
| `verify` | OMH's code                                                              | `joined`, `interrupted`, `prompted` |
| `ready`  | the user                                                                | `edited`, `shipped`                 |
| `ask`    | the user                                                                | `answered`                          |
| `done`   | nobody: a prompt or [more work](#work-after-done) starts the next quest |                                     |

## Events

| Event         | Raised by                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------- |
| `approved`    | a prompt to the Conductor while the quest is at `plan`                                             |
| `idle`        | the host, when the Conductor stops                                                                 |
| `joined`      | the `verify` effect, when it has a result                                                          |
| `edited`      | a stop at `ready` after the Conductor changed the tree, with no prompt held there                  |
| `shipped`     | a push or PR command that exits 0                                                                  |
| `answered`    | the user's answer, or their next prompt while OMH waits for one                                    |
| `interrupted` | the user, by interrupting a stop while OMH verifies, or a restart that finds the quest at `verify` |
| `prompted`    | a prompt while the quest is at `verify`                                                            |

## Edges

Within one node and event, the first edge whose guard passes wins.

| From     | On            | When                                                      | To       | Effects                           |
| -------- | ------------- | --------------------------------------------------------- | -------- | --------------------------------- |
| `plan`   | `approved`    |                                                           | `build`  |                                   |
| `build`  | `idle`        | the tree was pushed, or a stop after a push has no change | `done`   |                                   |
| `build`  | `idle`        | OMH already judged this tree red                          | `build`  |                                   |
| `build`  | `idle`        | the tree changed                                          | `verify` | notice `verifying`, run the check |
| `build`  | `idle`        | the tree didn't change                                    | `done`   |                                   |
| `verify` | `interrupted` |                                                           | `build`  |                                   |
| `verify` | `prompted`    |                                                           | `build`  |                                   |
| `verify` | `joined`      | green                                                     | `ready`  | notice `green`                    |
| `verify` | `joined`      | red, rounds left, progress made                           | `build`  | notice `red`                      |
| `verify` | `joined`      | any other red                                             | `ask`    | ask about the failure             |
| `ready`  | `edited`      | at most `fix.maxRounds` times without the user            | `build`  |                                   |
| `ready`  | `shipped`     |                                                           | `done`   |                                   |
| `ask`    | `answered`    | the user chose to stop                                    | `done`   |                                   |
| `ask`    | `answered`    |                                                           | `build`  |                                   |

No edge leaves `build` on `idle` while [something is pending](#when-a-stop-counts).

**Green means that the check did not fail.** Work that no check speaks for counts as green too, and the ship guard stands between it and a push.

### How a quest ends

The trace has one of five outcomes for each quest that ended:

| Outcome     | When                                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| `shipped`   | its push went out                                                                                           |
| `no-change` | a stop found nothing changed                                                                                |
| `abandoned` | the user chose **Stop here**                                                                                |
| `ready`     | the next quest took its place while it was at `ready`                                                       |
| `replanned` | a [prompt to the plan agent](#what-a-prompt-does) took its place while it was at `build`, `verify` or `ask` |

The last two take no edge: the runner closes the quest as it starts the next one (`open` in `runtime/runner.ts`).

## When a stop counts

The host reports every stop, also one that isn't the end of the work. So `build` waits while:

- **a question or a form is open**
- **a report is still to come**, from a Scout or another job. Otherwise the check could run before the Conductor has read what its Scouts found.
- **a `/goal` is active**, since its next round would edit after the quest ended
- **[the Conductor's own run of the check](#the-conductors-own-check-in-the-background) is in the background**

Any other shell that the Conductor left running holds nothing, because a dev server never ends. One that a subagent left running does hold every stop until it ends, since the subagent's report is still to come. From OpenCode 2.7 on, a server that it leaves with `persistent: true` doesn't.

**A question in plain text looks like finished work.** The Conductor's prompt asks it to use the question tool, which holds the turn open.

### The Conductor's own check in the background

**A stop waits for it**, since a second run beside it would work on the same files, and either can then fail for no reason of its own. OMH knows the run by its command line, which the host lists at each stop.

**It doesn't wait** (`awaitsRun` in `graph/guards.ts`):

- on a tree that has its pass or was just pushed, since OMH would run nothing
- once the quest has had its review, unless the fix of a refusal is due another. A quest that waits takes in your next prompt, and after a push that one is to get a quest and reviews of its own.

### Stops that need no check

- **The tree was already pushed.** The Conductor often edits, checks, commits and pushes in one run. The guard has judged that commit, so the stop ends the quest as `shipped`. The quest also keeps the work tree at that push, in case files from before the quest were left out.
- **A remote has every commit behind `HEAD`, and nothing else in the tree is the quest's.** After "pull main", the tree is another one with no work of the quest's in it, and a red would tell the Conductor to fix what others merged. OMH goes by the remote-tracking refs. A file that is uncommitted but as it was when the quest started, such as the user's notes, is no work of the quest's either.
- **OMH already judged the tree red.** Telling the user why a failure stays also ends in a stop. Verifying the same tree again would repeat the failure, and OMH would ask while the user still reads the reply. The quest waits at `build` with no notice. Only a pass since then changes that, such as after an install outside the tree.

A commit that a remote has is verified all the same when the quest may have work that went out unseen, as with `gt submit`. The signs are that the Conductor used an edit tool or that OMH has judged a stop of this quest, with no push seen by the guard. A merge or a rebase that no remote has is always a change.

## When the check passes

**A pass from before the stop costs no model request.** A notice posted during a stop continues the run, so the Conductor would answer it. When the tree already has its pass, OMH posts no `verifying`, and the `green` is quiet: the user sees the line, and the Conductor reads the text with their next prompt. A project whose check nothing names goes the same way, and once the user has said that there is none, OMH says nothing.

**The notice leaves the push to the user's request.** A model reads a notice as the user's message. So its text says to push only if the user asked for it, and a quiet one asks for nothing.

**A green must not loop.** A notice that continues the run brings another stop, and the tree can move by itself, as when a dev server writes a log. Two rules end that:

- **Only the Conductor's work is judged again.** A stop after a green holds none when the Conductor ran no tool since [OMH last looked](#work-after-done) and no shell of its own ended.
- **`ready → build` has a cap**: `fix.maxRounds` times with no prompt from the user, and no "Keep fixing". Quests that go on after `done` count towards it too.

## When the check fails

A red sends the Conductor back with one notice, which carries the end of the output. **The user is the last resort, not the first.**

1. **Fix rounds**, at most `fix.maxRounds`. Each one needs progress: a failure that repeats ends the rounds early, since more of them would only spend time. OMH compares failures by the last lines of the output, with durations, hashes and numbers taken out.
2. **The user.** They choose to stop, or to continue with fresh rounds.

Every green resets the count, and so does a prompt from the user, since the caps are for a loop with no user in it. Without that, an old failure in the repo would stop their next task with a question. An answer to a question of the Conductor's resets nothing: the Conductor decides when to ask, so a question must not lift a cap.

**The output is marked as output.** It stands in `<output>` tags with a mark on each line, followed by a sentence that says what it is. The Conductor reads a notice as the user's message, and a test's name or a dependency's error can hold a sentence for an agent. With nothing around it, a small model does what the output says.

**OMH's own run gets [the environment of the Conductor's latest command](../reference/check.md#its-environment)**, once there is one, so a failure prints the same whichever of the two ran the check.

## What a prompt does

It depends on where the quest is, and on the agent that the prompt goes to (`onPrompt` in `runtime/runner.ts`):

| The quest is at    | A prompt to the Conductor                           | A prompt to the plan agent |
| ------------------ | --------------------------------------------------- | -------------------------- |
| `done`, or no node | starts a quest at `build`                           | starts a quest at `plan`   |
| `plan`             | approves the plan, and is a follow-up               | is a follow-up             |
| `build`            | is a follow-up                                      | starts a new quest         |
| `verify`           | [ends the run](#during-a-check), then as at `build` | the same                   |
| `ready`            | [is held](#a-prompt-at-ready-is-held)               | starts a new quest         |
| `ask`              | answers "keep fixing", and is a follow-up           | starts a new quest         |

**A follow-up** stays with the quest, so the Critic reads it beside the first prompt, and it gives fresh rounds. A prompt to any other agent, such as `build`, moves nothing.

### A prompt at `ready` is held

It can ask to ship the work, or for new work. Only what follows tells which:

- **A push** ships the quest that it came in.
- **An edit, or a stop on a changed tree,** closes the quest and starts the next one from the held prompt, as of when it came.
- **A push that the Critic refuses** makes the prompt a follow-up. The fix stays in the quest that has the task, the defects and the count of its reviews. A push refused for any other reason leaves the prompt held.

What the user says while a prompt is held goes where that prompt goes. The prompt stays held past the push, since one prompt can ask for both, as in "push it, then fix the docs". If `HEAD` has new work by the next push, that push starts the next quest first. But a prompt that comes after the push starts the next quest at once, without the held one.

### During a check

OMH does a stop's work inside the stop. The idle hook holds the run open while `verify` runs, and a status notice tells the user why they wait. The result's notice then continues the same run.

**A prompt or an interrupt ends that work.** OMH drops the result and posts nothing, the quest goes back to `build`, and the next stop verifies the tree as it is then. So no work runs detached from a stop, and OMH never starts a run on its own.

- **A prompt** would otherwise wait, since the host hands it over only once the stop's work is done. Most prompts ask for a change, so the result would be for a tree that is about to go.
- **An interrupt** mostly means that the user has changed course. A restart that finds the quest at `verify` counts as one.

A prompt that changes nothing costs a new run: "any news?" at the next stop, and "push it" at the push. OMH doesn't keep the old run for these. It would go on beside the Conductor's next edits, and a failure would then count against a tree that the check never read as a whole. Prompts that come faster than the check ends can keep every stop from its result. **The push is the backstop**: the guard runs the check while the push waits, and a prompt doesn't end that run.

**A `verify` that throws leaves the quest at `verify`** until the next prompt or a restart, with a `fault` row in the trace. The next stop doesn't try again: the `verifying` notice continues the run, so a bug would loop.

## Work after `done`

A quest can end while the Conductor still has work to do. A shell that it left running ends, wakes it, and it edits, commits or pushes with no word from the user. Or it goes on after a push, in the same run.

**That work goes on in a next quest**, which the next stop or push starts. The quest has the same ask and follow-ups, so the Critic reads the work against what the user asked for, and its pushes get reviews of their own. A push starts one for any commit but the last one pushed, so a file that the last push left out is read too.

**A quest begins where OMH last looked.** By the time a stop, a push or a prompt starts one, the tree already has the work in it, and measured from there, nothing would have changed. OMH looks when a quest comes to `ready` or `done`, and again at each stop there that finds nothing new. It keeps the tree, and how many tools the Conductor has run (`graph/looked.ts`):

- **With no tool run since, a change is the user's own.** It starts no quest, and the next prompt's quest begins at the tree as it is.
- **With one, a change may be the Conductor's.** The next quest begins at the tree that OMH last saw. That holds for a prompt's quest too, so an edit made just before the prompt is still checked. At a stop, a shell of its own that ended counts as a tool run.
- **A push moves the tree on, but not the count**, since the Conductor can edit beside its push. The cost: what the user edits between a push and the next stop counts as the Conductor's.

Four things start no quest:

- **A read, or a pull of what others merged.** It holds none of the Conductor's work.
- **Any work after "Stop here".** The user has ended the task, so only their next prompt starts one.
- **Work in another folder.** What OMH saw in one says nothing of another, which may hold the user's own unfinished work. So a push from another worktree starts none, and once the session itself has moved, only the user's next prompt does.
- **Work past the cap.** Going on spends the same `fix.maxRounds` as `ready → build`, or a Conductor told to fix what each review lists would never end. A stop then checks nothing until the user's next prompt, whose quest takes that work in. Each push is still checked, and reviewed while its quest has a review left.

## What the tests hold

`graph/edges.test.ts` checks the table against [invariant 5](architecture.md#5-every-loop-has-a-cap-and-an-exit), and each test also fails on a table broken on purpose:

- **No trap**: `done` can be reached from every node.
- **No unbounded loop**: without the edges that declare a bound and those that only the user raises, the table has no cycle. An edge from a node to itself with no effect doesn't count, since the run ends there.
- **No bound in name only**: an edge that names a counter as its bound is refused once that counter is spent.

A quest that goes on after `done` takes no edge, so `runtime/after-done.test.ts` holds its cap.
