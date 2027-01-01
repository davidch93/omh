# The metrics report

It reads [a trace](files.md#reading-the-trace) and sets its quests against OMH's targets: their time, OMH's overhead, the check runs, the pushes and more. It is a script in OMH's own repo, not part of the installed plugin, so run it from a clone, after `bun install`:

```sh
bun run --silent omh:report --since 2026-01-31 <your project>/.git/omh
```

- **The directory** is [the one that holds OMH's files](files.md). Name several to get one report over them all. A session that worked in two repos has quests of its own in each.
- **`--since`** keeps the quests that started on that day or later. Without it, the report covers every quest in the trace.
- **`--silent`** keeps Bun from printing the command first, which names your directory.

It prints a Markdown table, ready to post: it names no command, path, session or branch. It names the models that the Critic ran on, without the provider's id, which can be your company's name.

Each line has a value, a target where there is one, and `n`, how many quests, runs or commits the value comes from. Missing data shows as `n/a (no rows)`, never as 0. `report/format.ts` has the lines and the targets.

## The quests

- **`Quests that went on after another`** began with no prompt from you, when the agent did more work [after a quest's end](../explanation/quest-graph.md#work-after-done). Each is a round of the same task, so a line counts them and the medians leave them out. Rounds are counted from your last prompt, so `in a second round or later` shows that one prompt led to several, as when the agent was told to fix what each review lists. An older trace doesn't mark them: there the line says 0, and each counts as a task of its own.
- **`Wall clock of a quest that changed something`** has a second line under it, `The same, with at most 150 changed lines`, for the small ones. Their size is what the last review read: lines added plus deleted, in every file, tests and lockfiles too.
  - After a fix, that review reads the whole change again, up to what a remote has. So work from an earlier quest that this push sends out counts as well. What the quest sends out after that review doesn't.
  - A quest has no size when the Critic didn't review it, when git failed, or in an older trace. It then counts only in the first of the two lines, so `n` is how many small ones the trace shows.
- **`Wall clock of a quest that changed nothing`**, such as a question, a review or a pull, is a line of its own. The targets for a quest's time, tool calls and overhead leave these quests out: OMH had nothing to check there, so they would only hide the others. One that only pushed counts in the overhead. Work that a quest pushed counts as a change wherever it was made, such as in another worktree.

## The check runs

**`Check runs by OMH that repeated the Conductor's`** were made on a tree where the agent had run the check. The line gives how many there were, their time in all, and how much of it someone waited for: the part with no review of the same quest beside it, since the push waits for that review anyway. Only this part is held against the target.

## The pushes and reviews

- **`Commits sent out that no review had read`** went out before the Critic had read that exact version in its session. The line first counts them all. Then it counts those whose quest had a review, by how the last one before the commit ended:
  - **refused**: in most cases, the quest had no review left for the fix. [`review.maxPerQuest`](configuration.md#options) allows more.
  - **failed**: that review read nothing. The quest gets no other of the same commit, and may have had none left for a new one. Its row in the trace says why, such as that it ran past `critic.timeoutMs`.
  - **passed**: in most cases, the quest had no review left for what it pushed later.

  The others had no review in their quest by then: the Critic was off, or the push published nothing new or came from [a folder that the session isn't in](../how-to/use-a-worktree.md). Such a push gets none later in a quest either, so the counts above can hold some too.
- **`Commits sent out over a review that refused them`** are those that you let out. If the check had passed on one, it isn't among those with no passing check.
- **`Reviews by the Critic`** has a line for each model that they ran on. It gives what a review took in time and in model requests, how many refused the push over a blocking defect, how many of those refusals you overruled, and how many reviews never came back. The requests are left out where the trace can't tell which were the Critic's, as when a Scout started beside it. Each model read other changes, so the lines don't say which one is stricter.
