# Architecture

This page explains how OMH v0 is built, and why. It records the decisions in the v0 epic (#1) and the scaffold spec (#2). The [glossary](../reference/glossary.md) defines its terms, such as check, quest, receipt and depth.

Most files named here do not exist yet. Each is reserved for the issue beside it, and that issue is the spec until its PR lands. Paths are under `packages/core/src/` unless they name a package. "The user" is the person running OpenCode with OMH, and "the project" is the repo they work in. The drawing calls the user "you".

## 1. Principle

Structure outside, freedom inside. Code owns the structure of a quest: when to verify, when to review, when to try again and when to ask the user. One agent, the Conductor, owns the work, with the host's own tools and nothing from OMH. There is one writer, so edits never conflict. Code routes the edges between phases, so no step depends on a model remembering a rule. Reads fan out to read-only helpers, the Scouts and the Critic, which can run in parallel because they cannot conflict. The project's own check is the signal: OMH records the Conductor's run of it as a receipt instead of grading the work itself.

## 2. The graph

```mermaid
flowchart LR
  intent(["intent"]) --> build
  intent -.->|deep| plan["plan · OpenCode plan agent"]
  plan -->|"you switch to the Conductor = approved"| build
  build["build · Conductor, the only writer"] -->|"stops, tree changed"| verify
  build -->|"stops, no change"| done
  build -->|"stops on the tree it pushed"| done
  build -->|"stops on a tree already judged"| build
  verify{{"verify · check ∥ Critic, then join"}} -->|"green, plan steps left"| build
  verify -->|green| ready(["ready · you push"])
  verify -->|"red · ≤ 3 rounds, stops on no progress"| build
  verify -->|"you interrupt"| build
  verify -.->|"cap spent · flag: escalate"| diagnose["diagnose · Critic, read-only"]
  diagnose -.->|"one more fix"| build
  diagnose -.->|"you interrupt"| build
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

`intent` is the quest's first prompt. Rounded nodes are where a quest starts, ends or waits for the user, and `verify` is the one parallel node. Dashed edges are optional: deep work, and the edges behind the `escalate` and `budget` flags. This drawing is made by hand. From #13 on, `graph/__snapshots__/graph.mmd` is generated from the edge table, and where the two differ, the snapshot is right.

**v0 ships with the Critic off.** `critic` and `escalate` default to off (#32), so the check alone decides, every quest without a plan stays at `direct`, and a spent fix loop goes straight to the user. With `critic` on, the Critic reviews what a quest's first push would publish, once (#20). That review is the ship guard's (section 3), not the graph's: no stop asks for one yet, whatever the flag says. In 30 quests OMH verified at a stop once, since the Conductor commits and pushes before it stops. The diagnosis (#22) isn't built, so leave `escalate` off: with it on, a quest whose fix loop is spent stops at `diagnose` with a fault. The graph keeps both behind their flags, and what this page says of a review at a stop, or of a diagnosis, is the design with them on.

All routing lives in one table, `graph/edges.ts` (#12), which the runtime, the tests, the trace and `/map` all read. The runtime is a pure reducer, `step(state, event, config) → { state, effects, edge }`, where the event carries the facts its edges read. It takes the first edge whose flag is on and whose edge guard passes, and returns the effects to run, as data, with the edge it took. The runner (`runtime/runner.ts`, #15) executes them, and it is the only writer of state. It queues each session's reads, updates and events, so a tool call's stats and a transition never overwrite each other. Because `step` is pure, each edge has its own unit test and a quest can be replayed from the trace. Because effects are declared on the edge taken, each notice matches the route the quest took. The facts `step` needs, such as the tree hash or whether a question is open, are computed before it runs (`verify/facts.ts`, #21), so it stays pure.

### Nodes

| Node       | Kind                                                   | On entry                                                       | Leaves on                                       |
| ---------- | ------------------------------------------------------ | -------------------------------------------------------------- | ----------------------------------------------- |
| `plan`     | agent: OpenCode's plan agent, which waits for the user | none                                                           | `approved`                                      |
| `build`    | agent: the Conductor                                   | none                                                           | `idle`, `budget`                                |
| `verify`   | code                                                   | runs the check and, when a review is due, the Critic, together | `joined`, `budget`, `interrupted`               |
| `diagnose` | code                                                   | runs the Critic in diagnose mode                               | `joined`, `budget`, `interrupted`               |
| `ready`    | human                                                  | none                                                           | `edited`, `shipped`                             |
| `ask`      | human                                                  | none                                                           | `answered`                                      |
| `done`     | human: the quest is over                               | none                                                           | none: the user's next prompt starts a new quest |

A review is due when the diff needs one, the plan is done (there is none, every step is ticked, or `plan.maxStopsPerStep` is reached), no review covers the tree, and the review cap is not spent (section 4). Only the code nodes have entry effects.

### Events

| Event         | Raised by                                                                                                                  |
| ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `approved`    | a user prompt to the Conductor while the quest is at `plan` (#15). The plan file is read first (#29).                      |
| `idle`        | the host, when the Conductor stops (#15)                                                                                   |
| `joined`      | the `verify` or `diagnose` effect, when it finishes (#21, #22)                                                             |
| `edited`      | a stop at `ready` after the Conductor's work changed the tree since its green, with no prompt held there (#15, #21)        |
| `shipped`     | a push or PR command that exits 0, with the tree it pushed (#19), and the work tree if it took all the quest's work (#58)  |
| `answered`    | the user's answer to a question from OMH, or their next prompt while it waits for one (#15)                                |
| `interrupted` | the user, by interrupting the run while OMH verifies or diagnoses at a stop, or a restart that finds the quest there (#15) |
| `budget`      | the Time-Turner, at 100% of a limit (#26)                                                                                  |

### Edges

Within one node and event, the first edge whose flag is on and whose edge guard passes wins. With no match the quest stays where it is, so a second `idle` that arrives while `verify` runs does nothing. Each event carries what its edges read (a stop for `idle`, a join for `joined`, the user's choice for `answered`, the pushed tree for `shipped`), so none can arrive without it. The edge into `ask` records which question it asks, saved with the transition, so the answer finds it after a restart. Each edge into `done` records how the quest ended: `no-change`, `shipped` or `abandoned`.

| From       | On            | Edge guard                                     | To         | Flag or bound   | Effects                          |
| ---------- | ------------- | ---------------------------------------------- | ---------- | --------------- | -------------------------------- |
| `plan`     | `approved`    |                                                | `build`    |                 | pin the plan, if one was written |
| `build`    | `budget`      |                                                | `ask`      | flag `budget`   | ask about the budget             |
| `build`    | `idle`        | the tree it pushed, nothing pending, plan done | `done`     |                 |                                  |
| `build`    | `idle`        | a tree OMH already judged, nothing pending     | `build`    |                 |                                  |
| `build`    | `idle`        | tree changed, nothing pending                  | `verify`   |                 | notice `verifying`               |
| `build`    | `idle`        | tree unchanged, nothing pending                | `done`     |                 |                                  |
| `verify`   | `budget`      |                                                | `ask`      | flag `budget`   | ask about the budget             |
| `verify`   | `interrupted` |                                                | `build`    | bound: the user |                                  |
| `verify`   | `joined`      | green, plan steps left                         | `build`    | bound: steps    | notice `step`                    |
| `verify`   | `joined`      | green                                          | `ready`    |                 | notice `green`                   |
| `verify`   | `joined`      | red, rounds left, progress made                | `build`    | bound: fix      | notice `red`                     |
| `verify`   | `joined`      | not yet diagnosed                              | `diagnose` | flag `escalate` | notice `diagnosing`              |
| `verify`   | `joined`      |                                                | `ask`      |                 | ask about the failure            |
| `diagnose` | `budget`      |                                                | `ask`      | flag `budget`   | ask about the budget             |
| `diagnose` | `interrupted` |                                                | `build`    | bound: the user |                                  |
| `diagnose` | `joined`      | the diagnosis failed                           | `ask`      |                 | ask about the failure            |
| `diagnose` | `joined`      |                                                | `build`    | bound: diagnose | notice `diagnosis`               |
| `ready`    | `edited`      | rounds left without the user                   | `build`    | bound: reopened |                                  |
| `ready`    | `shipped`     |                                                | `done`     |                 |                                  |
| `ask`      | `answered`    | the user chose to stop                         | `done`     |                 |                                  |
| `ask`      | `answered`    |                                                | `build`    |                 |                                  |

Green means the check did not fail and the Critic asked for no fix. So a project with no check, which the ship guard asks the user about before a push (#19), still counts as green, and so does a Critic that ended in `error`. A join names the tree its receipt speaks for, which after a check that fixes files is the tree it left, so the next stop finds that tree already judged (#21).

`idle` fires at every stop, including a turn that ends on a question and one that leaves a background job running, such as a Scout, whose end wakes the Conductor again. So `build` leaves on `idle` only when nothing is pending: no question or form is open, no `/goal` drives another round, and no report is still to come, from a Scout or another job. Otherwise a quest could end at `done`, or run the Critic, before the Conductor has read its Scouts, and a goal's later edits would land after the quest ended. A shell the Conductor left running does not count, because a dev server never ends and would hold `build` for good. The first stop after the goal ends moves on as usual, to `verify` or `done`. The Conductor's prompt asks it to use the question tool rather than end a turn with a question: the tool holds the turn open, while a question in plain text stops like finished work (#6, #23).

The Conductor often pushes before its first stop: it edits, runs the check, commits and pushes in one run. The ship guard passes a push only with a passing receipt on that tree or the user's yes, so a stop on the very tree it pushed ends the quest as `shipped`, with no second verify. Verifying it again could cost the Conductor a turn, for a `green` notice about work it has already pushed. A stop after more edits verifies as usual (#19). Beside files from before the quest, the work tree is never the tree pushed. So the quest also keeps the work tree at such a push, and a stop on it ends the quest too: after the user's yes to a failing check, a verify would have the Conductor fix what they just accepted (#58). The notice never tells the Conductor to push: it reads a notice as the user's message, and a push follows only the user's own request (#6, #21).

A stop on the tree of the last join changes nothing (#21). The `red` notice tells the Conductor to fix the failures or tell the user why not, and telling the user stops on the same tree. So does a question in plain text. Verifying that tree again would repeat the failure, which reads as no progress, and the quest would go to a diagnosis or a question while the user still reads the reply. So the quest stays at `build` with no notice, the run ends, and the next move is the user's. The ship guard still stands between that tree and a push. Two things change a verdict and no tree, so then the same tree is judged again, on the receipt OMH already holds:

- **The plan is done** since a green that left steps. The Conductor's ticks are in the plan file, outside the work tree, so the last tick changes no tree, and that tree still needs its review and `ready`.
- **The check has passed** since it failed. The fix was outside the tree, such as an install or a service started, or a flaky test passed. The receipt is the verdict (invariant 4), so the quest goes green. The Critic's blocking defects stand until the tree changes.

**A pass from before the stop costs no model request** (#60). A notice posted during a stop continues the run, so the Conductor answers it with one more message. When the tree already has its pass, from the Conductor's own run or from OMH's at a push, and no Critic ran, nothing is left to wait for or to act on. So OMH posts no `verifying`, and the `green` is quiet: the adapter posts it one second after the run has ended (#64). `opencode run` exits only once the session's inbox is empty, and a notice posted with `resume: false` right at the run's end stays there, so it never exits. With `--standalone` the server stops with the run, so the notice may never be posted. The user still sees the line, and the Conductor reads the text with the user's next prompt, in the same request. Every other notice still continues the run. So does a pass that OMH ran the check for at the stop: `verifying` told the user why they wait, and a plugin cannot take a posted notice back on OpenCode 2.5.1.

**A green must not loop.** A `green` notice that is not quiet continues the Conductor's run, so it brings another stop. If the tree moved by then, that stop would verify, post the next green and stop again, with no user in between. The tree does move on its own: a dev server the Conductor left running writes a log or a database that the project does not ignore. On a real model, one such file cost 19 check runs in 6 minutes before the run was stopped by hand. Two rules in the graph end it (#21):

- **Only the Conductor's work is judged again after a green.** A stop holds none, whatever the tree says, when the Conductor has run no tool since the last join and no shell it left running has ended. A shell's end wakes the Conductor, so a codegen that finishes after the green is verified, while a dev server, which never ends, is not. After a red the tree alone decides, since a fixer such as pre-commit fails and leaves its fix behind, and the ladder bounds that loop.
- **`ready → build` has a cap**: at most `fix.maxRounds` times with no word from the user, for a Conductor that does run a tool after each green. Past it, the quest waits at `ready`, and the ship guard still checks whatever is pushed.

More often the Conductor reports that the work is ready, and the user's next prompt says what to do with it. A prompt at `ready` is held, because only what follows tells whether it asks to ship the work ("push it") or for new work. A push ships the quest it came in, along `ready → done`. The Conductor's first edit, or a stop on a changed tree, closes the quest at `ready` and starts the next one from the held prompt, its time and its tree, so the new work is measured and reviewed as its own change. One prompt can ask for both, as in "push it, then fix the docs", so it stays held past the push, and work after it starts the next quest the same way (#19). Deciding at the prompt would split each task the user ships by asking into two quests, and the ship guard would judge the push in a quest with no change and no review. A prompt at `done`, or one to the plan agent, starts the next quest at once (#15).

OMH does a stop's work inside the stop. The idle hook holds the Conductor's run open while `verify` runs, and when there is a wait, a status notice tells the user which tree OMH is verifying. The result's notice then continues the same run, unless it is quiet. If the user interrupts, OMH drops that work and posts nothing, and `interrupted` takes the quest back to `build`, so the next stop verifies the tree as it is then. A restart that finds the quest at `verify` or `diagnose` does the same, so no work runs detached from a stop and OMH never starts a run on its own (#6, #15).

#13 checks the table in CI: every node is reachable, `done` is reachable from every node, `verify` and `diagnose` always leave, every edge from a code node back to `build`, and `ready → build`, is bounded, by a counter or by the user's interrupt, and the human nodes never move on `idle`. All of it must also hold with each flag off, and with every flag off.

## 3. Components

### Agents

| Role       | Agent id                  | Display name                      | Registered by                                           | Writes                          |
| ---------- | ------------------------- | --------------------------------- | ------------------------------------------------------- | ------------------------------- |
| Conductor  | `conductor`               | Headmaster Dumbledore — Conductor | `conductor.ts` (#23)                                    | the project, as its only writer |
| Critic     | `critic`                  | Professor Snape — Critic          | `review/critic.ts` (#20)                                | nothing                         |
| Scout      | `explore`, the host's own | Hermione Granger — Scout          | `scouts.ts`, which transforms it (#23)                  | nothing                         |
| Plan agent | `plan`, the host's own    | the host's own                    | `plan/agent.ts`, which adds planning instructions (#29) | only its plan file              |

Each id is a constant in `host/types.ts` (#4). Each display name comes from the cast in `packages/assets/src/cast.ts`, keyed by role.

### Who does what

| Component                      | What it does                                                                                                                                                                                                                                | Owner                                                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Conductor                      | The user's primary agent. It works its own way with the host's prompt, tools and permissions. OMH adds a short prompt after the host's, and takes away three things: any subagent but a Scout, automations, and other sessions.             | `conductor.ts`, `packages/assets/prompts/conductor.md` (#23)                                                                                  |
| Scouts                         | OpenCode's `explore` subagent, made read-only, on a cheap model when `scout.model` names one, with one return format: a conclusion, evidence (`path:line`, URL or query), then gaps. Findings go on the card.                               | `scouts.ts` (#23)                                                                                                                             |
| Critic                         | Off by default (section 2). One clean-context, read-only pass over what a quest's first push would publish. It answers through a schema-checked `submit`, and code derives the verdict. Diagnose mode is to reuse it.                       | `review/critic.ts`, `review/brief.ts`, `review/checklist.ts`, `review/change.ts`, `review/diagnose.ts`, `packages/assets/prompts/` (#20, #22) |
| Plan agent                     | OpenCode's own planner, with OMH's planning instructions. Switching to the Conductor approves the plan, which OMH pins. OMH reads the Conductor's `- [x]` ticks at each stop.                                                               | `plan/`, `packages/assets/prompts/planning.md` (#29, #30)                                                                                     |
| Graph and state                | The edge table, the pure `step`, its checks and Mermaid export. The runner that executes effects and alone writes state. The facts, effect and notices around `verify`.                                                                     | `graph/`, `runtime/`, `verify/` (#10, #12, #13, #15, #21)                                                                                     |
| Receipt gate (Prior Incantato) | Resolves the project's check. A run whose exit code speaks for it is a receipt (`countedRun`). OMH runs the check itself only when none matches the tree, at a stop or a push. Without a pass, a push needs the user's yes.                 | `gate/check.ts`, `gate/check-line.ts`, `gate/receipts.ts`, `gate/ship.ts` (#16, #19)                                                          |
| Diff guards                    | Pure reads of the diff that raise a guard flag when tests are deleted or skipped, assertions weakened, a threshold lowered or a gate file edited. A flag never blocks.                                                                      | `gate/diff-guards.ts` (#18)                                                                                                                   |
| Sorting Hat                    | Decides whether the diff is small, whether it needs review and whether a review still covers it. It sets the depth, nudges a wide change toward planning, and owns `/review`.                                                               | `review/triage.ts` (#17)                                                                                                                      |
| Obliviate                      | Masks stale read and shell output in batches of steps, with the reasoning written before the batch began, so the prompt cache holds.                                                                                                        | `context/mask.ts` (#24)                                                                                                                       |
| Quest card                     | The quest's state rendered by code, with the user's ask verbatim, written into a pinned entry at each compaction.                                                                                                                           | `context/card.ts` (#25)                                                                                                                       |
| Time-Turner                    | Meters tokens, cost and time on the host's usage events. It warns at 80% and interrupts at 100%.                                                                                                                                            | `budget.ts` (#59, #26)                                                                                                                        |
| Trace and `/map`               | One trace row per quest start and end, later prompt, model request, transition, receipt, ship attempt, review, budget event and fault. `/map` shows the live node and the path, and `omh:report` measures the trace against the v0 targets. | `trace.ts`, `map.ts`, `report/` (#14, #27, #28)                                                                                               |
| HostPort                       | The one interface for every host call, in OMH's words, with an in-memory fake for tests. The adapter implements it on OpenCode 2. A small part of it runs in OpenCode's TUI, which would not show OMH's questions otherwise.                | `host/`, `packages/opencode2/` (#4, #9)                                                                                                       |
| PR summary                     | Appends the ask, plan, receipt, review and guard flags to the description of a PR the Conductor opens.                                                                                                                                      | `gate/pr-summary.ts` (#31)                                                                                                                    |

### The ship guard

The guard reads the Conductor's shell line before it runs, and judges the commit the line would push: the tree of `HEAD`, not the work tree, so an uncommitted fix cannot vouch for a broken commit. A passing receipt on that tree lets the push run. When nothing has run the check, and a run would settle the push, OMH runs it while the push waits, then judges again (#60). Otherwise the guard refuses when the Conductor can settle it, and the refusal names how. It asks the user when only they can: no check resolves, no receipt can exist for the commit, the commit leaves out only changes from before the quest, a refusal over the quest's own did not settle it, or the check fails on it (#19, #58).

- **Why OMH runs the check itself**: sending the Conductor to run it and push again costs two model requests, for the same receipt. A status notice says why the push waits. It costs no request, since the Conductor reads it with the push's own result. So its text says that the push runs only if the check passes: without that, the Conductor told the user it had not seen the result. After a pass the guard reads everything again, as for a new push: a pass speaks for the tree the run left, and the check may have written a file. After a failure it refuses, with the end of the output, since the Conductor has not seen that failure and can often fix it. The same commit pushed again is then a question. One push runs the check at most once.
- **Why the Critic reads the change here** (#20): the push is the last moment before others see the work, and the guard already holds it there. With the `critic` flag on, a push that would otherwise go out, or that waits for OMH's run of the check, also waits for one review, if the quest has had none, changed something, and would publish more than a small change (section 4). The two run side by side, and any other refusal or question comes first.
- **Why a review reads what the push would publish, and not what changed since the quest started**: it compares the commit with the newest one behind it that a remote has, going by the remote-tracking refs. After a merge of `main` into a branch whose PR is open there are two, and a file that is as one of them has it is left out. The quest's start tree is whatever the user had checked out. From a branch whose PR is still open, the new branch would show that PR's work as deleted. After a `git pull`, what others merged would read as the quest's own. And the work of an earlier quest that was never pushed would go out unread. So the brief says when a change may hold work from before the ask. The cost: after a rebase, or an amended commit that was already pushed, the review reads the whole branch again.
- **Why a review refuses a push only once**: the Conductor has not seen the defects, so the refusal lists them all, with the check's output if that failed too. Then it fixes them, and the new commit goes out on the check alone: one review per quest can't loop. Or it pushes the same commit again, and the user is asked, with the first defect. A review that fails or runs out of time holds nothing, since a Critic that is down would otherwise stop every push, and it still counts as the quest's one. An interrupted one leaves no trace, so the next push gets it.
- **Why a red commit is a question**: the user can push from their own terminal, so a refusal would protect nothing. It would only teach them to push outside OMH whenever the repo was red before they asked.
- **Why a commit and a push in one line are refused**: the guard reads `HEAD` before the line runs, so in `git commit -am x && git push` it would judge the commit before the one pushed, and that one often has a pass. The same goes for `git pull --rebase && git push`. The Conductor's prompt says to push in a command of its own. The guard holds without that line, which only saves the refused turn.
- **Why a push from another worktree is a question**: a quest is bound to the work tree OpenCode was opened in. Only check runs there give receipts, and only its changes reach `verify`. A push after `cd ../other`, or by `git -C ../other`, is judged on that worktree's own commit, and no run the Conductor could make there would let it through. The same holds in a session with no quest. To get OMH's checks in a worktree, open OpenCode in it.
- **Why changes from before the quest are a question**: a run of the check reads the work tree, so while the commit leaves part of it out, no run gives that commit a receipt. The guard compares the files left out with those the quest changed. The quest's own, such as a forgotten `git add`, are the Conductor's to commit, so the push is refused and the refusal names them, whatever the check said. The rest, such as the user's `notes.md`, the Conductor should not commit or delete, so the user is asked. Their yes lets the push run and never counts as a pass. An ignored file is in no tree, so naming an untracked one that always sits there in `.git/info/exclude` ends the question.
- **Why a push refused over the quest's files is a question when made again**: a file that changed during the quest is not always the Conductor's. The user edits their notes while it works, or the check writes a report that git does not ignore. The guard can't tell, and refusing each time would leave no way out but to commit the file or to stash the user's work. So it refuses a commit over its files once in a quest, and then asks, naming every file left out. A file that keeps changing, such as a dev server's log, outdates every run of the check, so the question then goes by the quest's latest run.
- **Why a commit already pushed goes out again unasked**: a push and then `gh pr create`, each in its own call, is how most PRs are opened. The commit went out with a pass or the user's yes, so in the same quest the PR for it needs no second answer. The quest keeps the tree the guard judged, not the one `HEAD` names after the line, which a later command in it may have moved.
- **Why a push piped into `tail` runs with `pipefail`**: `tail` exits 0 whatever the push did, so a push that failed would end its quest as `shipped`. The guard turns `pipefail` on only when that pipe is the line's one pipe and its last command. It applies to the whole line, so in `git log | head -1 && git push | tail -5` it would fail the first pipe, and the push would never run.
- **Why a guard that fails refuses**: the adapter catches a handler's error and lets the call run (rule 7), so the guard turns its own into a refusal.

It is a guardrail for the Conductor, not a security boundary. It splits a line as the shell does, past quotes, heredocs, comments and subshells, but it does not expand or run anything: a push hidden in a variable, a `$(…)`, an `eval` or a script passes unseen, and so does one behind another command, as in `timeout 60 git push`. Of the commands that move `HEAD` it knows only git's own, so in `npm version patch && git push` it judges the commit before the new one.

## 4. Depths

The depth comes from the diff that exists, not from a guess at the request. The user or the model can raise it, never lower it. Only the size of a small diff is built, and the review before a push reads it (#20). The rest of this section is the design for a review at a stop (#17).

| Depth    | When                                          | What `verify` runs                                                                   |
| -------- | --------------------------------------------- | ------------------------------------------------------------------------------------ |
| Direct   | no plan was approved, and no review is needed | the check, usually a receipt already witnessed, so no extra run                      |
| Standard | no plan was approved, and review is needed    | the check and the Critic, in parallel                                                |
| Deep     | a plan was approved                           | the check after each step, and the Critic once the plan is done, if review is needed |

A small diff has at most 3 files and 100 lines, added plus deleted. Before a push, that is what the push would publish (section 3). At a stop, it is the quest's change: from the tree the quest started on to the tree at the stop, so work from before the ask never counts. It touches no risk path and raises no guard flag. The limits are config (`small`), and `riskPaths` and `guards` add patterns to the built-ins, so a user's list never drops one (`config.ts`, #10). With no plan, a diff of more than 8 files across at least 2 top-level directories gets one notice suggesting the plan agent, and needs review.

**A review covers a tree, plus a small change after it.** While the `critic` flag is on, review is needed when the diff is not small, or after `/review`. A review counts for the tree it read, and for any later tree whose change since that one is small. A review that ended in `error` counts for no tree. So a `fix` verdict followed by a small fix goes back through the check only. A larger change runs the Critic again, at most `review.maxPerQuest` (2) times per quest. Past that, the ship guard asks the user.

Why a tree: `idle` fires at every stop, including a question halfway through the work. If one review counted for the whole quest, it could land on half a diff, and the rest would ship unreviewed. Tying each review to a tree closes the hole, and the small-change allowance keeps a one-line fix from costing a second review.

## 5. Escalation ladder

A red `verify` sends the Conductor back with one notice. It carries the check's failing output and the Critic's blocking defects, so one round answers both.

1. **Fix rounds**, at most `fix.maxRounds` (3). A round is a changed tree that is still red: a stop on the tree OMH already judged spends none (section 2). Each needs progress: if the failure repeats, the ladder moves on without spending the remaining rounds. A failure is compared by its signature, the last lines of the check's output with durations, hashes and numbers stripped, or the blocking defects when only the Critic is red.
2. **One diagnosis**, behind the `escalate` flag, which is off by default. The Critic reads the failing output, the open defects and the diff in a fresh context, and returns the root cause and the smallest fix. The Conductor gets one more attempt. If that attempt ends on a new failure, it can still spend the rounds a repeat left.
3. **The user.** Once the diagnosis is used or switched off, a red with no round left or a repeated failure asks the user, and so does a diagnosis that failed, with the last failure as evidence. They choose to stop, or to continue: back at `build` with fresh fix rounds, still cut short when a failure repeats, but no second diagnosis, so OMH asks again once those are spent. A notice tells the Conductor either answer. After a stop it costs no request: the `verifying` notice from before the question gives the Conductor one more turn anyway, and with nothing else to read it said that it was waiting for the result (#76).

With the defaults that is three fix rounds, then the fourth red asks the user. With `escalate` on, the fourth red goes to `diagnose`, one more fix follows, and the next red asks. Every green resets the count, so each red streak gets its own ladder. The user's prompt gives fresh rounds too, as "continue" does, and no second diagnosis: the caps stop a loop that has no user in it. In a repo that was red before the quest, the Conductor says so and the user moves on, and without this the same old failure would count as no progress and stop their next task with a diagnosis or a question.

The Time-Turner sits above the ladder and caps the whole quest. Its time counts each run, from its start to its stop, so a quest that waits on the user overnight spends none. At 80% of its token, cost or time budget it warns the Conductor once. At 100% it interrupts the session and asks the user to extend the budget by half, or to stop.

Why a ladder: a failure that repeats unchanged is not converging, and more rounds of the same writer spend time without progress. A separate read of the cause is the cheaper next step, and the user is the last resort, not the first.

## 6. State on disk

| Path                                       | Holds                                                                                                                                      | Written by               |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ |
| `<git-common-dir>/omh/runs/<session>.json` | the session's quest state, saved by the runner at every transition and update                                                              | `runtime/store.ts` (#10) |
| `<git-common-dir>/omh/events.jsonl`        | the trace: one row per quest start and end, later prompt, model request, transition, receipt, ship attempt, review, budget event and fault | `trace.ts` (#14)         |
| `<git-common-dir>/omh/debug.log`           | one line per host hook, only with `OMH_DEBUG=1`                                                                                            | the adapter's `debug.ts` |

`<git-common-dir>` is what `git rev-parse --git-common-dir` prints, made absolute and resolved through links (`paths.ts`), so every worktree names it the same way. [`files.md`](../reference/files.md) says what each file holds about the user's work.

- **Why the common dir**: in a linked worktree `.git` is a file, so a literal `.git/omh/` breaks. The common dir is one place shared by every worktree of the repo.
- **Why outside the work tree**: state never shows in a diff, a tree hash or a commit. **Nothing is committed to the project**: no specs, plans or memory. The durable record goes in the PR description instead (#31).
- **Why at every transition**: a quest resumes after a restart, and the bench can replay it. Writes are atomic (a temp file, fsync, then rename). State carries a version `v`, and a file with an unknown one is set aside as `*.v<N>.bak` while a fresh state starts, so an upgrade never fails on old state. A file that does not parse or cannot be read is set aside as `*.invalid.bak` the same way, so no save overwrites it, and the store refuses to save a state that breaks its schema, so it never writes one.
- **Why run files are pruned**: each session leaves one, and nothing tells OMH that a session is closed. At each start the runner removes the run files, their backups and any temp file a killed save left that nothing has written for 30 days, so a session resumed after that starts afresh.
- **Why every list is capped**: the runner rewrites the whole state at every update, tool calls and usage reports included, so no list in it may grow with the length of the work. Each cap is in `QUEST_LIMITS` (`graph/quest.ts`), and the store refuses a state past one. Receipts keep the latest 20 across quests: a tree with no receipt is checked again, so dropping one costs a repeat run, never a verdict.
- **Why append-only rows**: the trace is a log, not a database. Each row is written whole, in one append of at most 4 KB, so concurrent sessions never interleave a line. A reader skips a line that is no row, such as one a crash cut short, and counts it, but keeps a row appended after it. A transition names its edge by `from`, `on`, `to` and note, not by an index into the table, so an old row still names the right edge after the table changes. It also carries the quest's totals so far, and each quest writes a start row, so a quest that nothing later closes, such as one left at `ready` when the user opens a new session, still has its wall clock and totals. A `prompt` row marks each prompt to an open quest, without its text, so a reader can tell the time a quest waited for the user from the time it worked. A `request` row gives each model request's prompt size and cost, since the state keeps only running totals. The host reports a request after the work it asked for, so a quest's last ones can come after its `done` row.
- **Why a trace write never fails its caller**: `append` returns a failure and never throws. The ship guard writes its row before it refuses, and the runner writes one before it runs a transition's effects, so a throw would let the push through (rule 7) or skip the effects.

The plan file belongs to OpenCode's plan agent, not to OMH. OpenCode 2.5.1 keeps it in `~/.opencode/plan/`, outside every work tree, and OMH learns its path from the plan agent's write (#6).

## 7. Invariants

These hold for every change. [`AGENTS.md`](../../AGENTS.md) lists them as instructions, on top of its rules. This section says why each one holds and what enforces it.

1. **Only the Conductor edits the project.** The plan agent writes only its plan file. Every helper is read-only through host permissions, or through a code check on helper sessions where permissions fall short (#8, #20), never through its prompt.

   Why: one writer means no merges and no conflicting edits, which is what makes fanning out reads safe. A prompt asks, and a permission holds. #20 asserts the Critic's permissions on the fake host's call log. On the host, a project's rules beat an agent's, so a project that allows everything would undo every agent rule. The adapter keeps the rules of each agent OMH registers or transforms over the project's, through the host's `permission.evaluate` hook, which sees each command of a line as the host split it, and it refuses three calls that no permission check sees. Two are to an agent limited to an allowlist: a background shell (#9), and a line that is more than plain commands, since the host passes over a variable set before an allowed command, which can make that command run any program (#82). The third is a Code Mode script, to an agent whose own rules deny it, as a Scout's do (#55). On 2.6.0 such a script can start a session on any agent, so a Scout could have had `build` edit and push. OMH narrows the shell of the host's `explore` and `plan` agents, which allow any shell (#23, #29), and the Critic's rules sit on its own session, which beats the project's (#20).

   The Conductor may start only Scouts (#23). The host also offers it `general`, a subagent that edits, and any the user added, and each works in a session of its own, beside the Conductor. The receipts and the ship guard read only the Conductor's calls, so a push or an automation from there would pass unseen. The same goes for any other session, so the Conductor may not start or prompt one either (invariant 2). Holding the Conductor to Scouts lets every gate ask one question, whether the call is the Conductor's. The user's other agents run as before in sessions without it.

2. **The Conductor gets no OMH tools and no rule prose.** Anything that must hold every time is code: an edge, an edge guard, or a hook such as the ship guard.

   Why: a rule in a prompt holds most of the time, and an edge in code holds every time. The Conductor's limits are the host's own permissions, invariant 1's rule on subagents included, and one hook, which refuses two kinds of call. It may not create an automation, because the host runs an automation's command later with no tool hook, where no receipt or ship guard sees it (#5, #23). It may not start or prompt another session, because that session can run `build`, which no gate watches. Since 2.6.0 OpenCode offers both to a Code Mode script by default and asks no permission for either. #23 tests the prompt's size and wording, and that OMH registers no tool.

3. **Routing happens only in `graph/edges.ts`.** A feature dispatches an event and never sets the node. Edge guards are pure, and the effects the table declares run only in the runner.

   Why: control flow spread across hook handlers drifts away from the table, and then the table, the trace and `/map` stop telling the truth. `AGENTS.md` rule 3 keeps `graph/` pure, rule 4 keeps state writes in the runner, and #12 tests every edge.

4. **A receipt is an exit code reported by the host for the exact tree.** An agent's claim never counts.

   Why: an agent can report a pass on a tree that has changed since, or on a piped run whose exit code belongs to `tail`. So a receipt needs the host's exit code, a line whose exit code speaks for the check, and the tree it speaks for: a pass names the tree the run left, so a check that fixes files vouches for the fixed tree, and a failure names the tree it started on, since what failed may be the fix the check made. One rule holds for the Conductor's runs and OMH's own. A run piped into `tail` counts only when the adapter ran it with `pipefail` on and says so in the result: the pipe then reports the check's own failure, and `tail` reads all its input, so it cannot cut the check short. A longer line that ends in the check, such as an edit and then `check | grep BUILD`, counts only as a pass: under `pipefail` it exits 0 only if the check did, while its failure may be the edit's, or a `grep` that found nothing. Agents often end a run this way, whatever their prompt asks for, and while it counted for nothing OMH ran the same check again (#69). What OMH cannot read as the shell does never counts, because a miss costs a run and a false pass lets a broken commit through the ship guard. In `echo $(date; check | tail -1)` the exit code is `echo`'s, and after a heredoc whose closing word is indented the shell runs nothing and exits 0. A line with another command after the check, as in `check; echo rc=$?`, never counts either, except for git commands that only read or record the work: `status`, `diff`, `log`, `show`, `add` and `commit`. Agents often type those after the check, and each such line made OMH run it again (#76). OMH runs them behind one `&&`, as in `check && { git add a; git commit -m b; }`, so an exit 0 still means that the check passed. After a failure none of them runs, and after a pass they run as typed. A commit's hook can rewrite files and commit them, which the check never saw, so a line with an `add` or a `commit` counts only when it left the tree it started on. The ship guard checks the tree of the commit being pushed, `HEAD^{tree}` (#16, #19).

5. **Every loop has a cap and an exit. Every optional edge has a flag, and the graph stays well-formed with any flag off.**

   Why: unbounded loops and dead ends are the classic state-machine bugs, and switching off a flag, for the bench or by the user, must not strand a quest. The caps are the fix rounds, as many returns from `ready`, the one diagnosis, `plan.maxStopsPerStep`, `review.maxPerQuest` and the budget. An `interrupted` edge needs the user's interrupt each time, and no edge guard waits on a job that may never end, such as a dev server (#6). `graph/validate.ts` checks the rules in section 2 with each flag off, and with every flag off (#13).
