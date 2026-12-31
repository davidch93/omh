# Files

OMH commits nothing to your project. Its files are under `omh/` in the repo's git directory, where no diff or commit sees them. To find it:

```sh
echo "$(git rev-parse --git-common-dir)/omh"
```

All worktrees of a repo share this directory. You may delete it while OpenCode is not running: open sessions then start afresh, the trace is lost, and OMH asks you again which command checks the project.

| File                     | Holds                                                                                                                                                  | Kept                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- |
| `runs/<session>.json`    | a session's latest quest, so that it survives a restart                                                                                                | 30 days after its last write |
| `runs/*.bak`             | a run file this version could not read, set aside: `<session>.v<N>.bak` from another version, `<session>.invalid.bak` if it is damaged                 | the same                     |
| `check.json`             | [your answer](../how-to/set-the-check.md#answer-omhs-question) to which command checks the project: the command, or `null` when there is none          | until you delete it          |
| `check.json.invalid.bak` | a `check.json` that OMH could not read, set aside                                                                                                      | until you delete it          |
| `events.jsonl`           | the trace: one JSON object per line, for each quest's start and end, later prompt, model request, move in the graph, check run, push, review and fault | until you delete it          |
| `debug.log`              | one line per OpenCode hook, only with `OMH_DEBUG=1`                                                                                                    | until you delete it          |

## Who can read them

Only your account, and one with administrator rights: `omh/` has the mode `0700`, and OMH creates each file in it with `0600`. If another account can enter `omh/`, OMH closes it at its next start in the repo. The files already in it keep their mode, and no other account can reach them. On Windows, or a disk that keeps no modes, who can read them is up to the system.

**`omh/` belongs to the account whose OMH wrote there first**, and OMH can keep nothing for another. For that one it checks no work at a stop, and each push is the question "OMH has no quest in this session". `ls -ld` on the directory names its owner. Two cases lead there:

- **Two accounts share the repo.** Give each a clone of its own.
- **OpenCode ran there once as root**, such as with `sudo`. Delete the directory as root.

**Git's copies of your work are not in `omh/`.** To see whether the work tree changed, OMH has git hash it. Git then stores each changed file among the repo's objects, as `git add` does, and `git gc` later removes those that no commit holds. It stores untracked files too, and no ignored ones. Another account that can read the repo's git directory can read them, also when the file itself is closed to it. So name a file that is yours alone in `.gitignore` or `.git/info/exclude`.

## What they say about your work

OMH sends these files nowhere, but some of what they hold also goes to [your models](../explanation/security.md#what-it-sends). Read this before you share a file.

- **`runs/<session>.json` holds your words**: the quest's first prompt in full, then your latest 20 prompts and answers to the Conductor's questions, up to 4,000 characters of each. An answer has its question and options with it. What you said earlier in the session, since its last push, is there with the same limits. The first prompt that you send after the work passed is there in full too, and what you say after that one has the same limits. It also holds the last 4,096 characters printed by each of the latest 20 check runs, and the Critic's findings.
- **`check.json` holds the command that you typed**, word for word.
- **`events.jsonl` holds commands as the agent typed them**, before the shell expands them, for check runs and pushes. `$GITHUB_TOKEN` stays a name, but a token typed in literally lands in the file. It never holds a prompt, but it can hold what you typed when OMH asked you for the check. For a push that OMH refused or asked about, it can hold the end of the check's output and the Critic's findings.
- **`debug.log` holds names and ids**: sessions, tools, exit codes and token counts. It holds no prompt, and of a command at most its name: a `refused` line names each command that a helper was refused, without its arguments. An `error` or `invalid` line can quote what went wrong, and an `exec` line what you typed when you didn't let OMH run the check.

## Reading the trace

Each row has `v` (the format's version), `kind`, `ts` (in milliseconds), `session` and `quest`. This prints every push, with OMH's verdict:

```sh
jq -c 'select(.kind == "ship") | {command, verdict, rule}' "$(git rev-parse --git-common-dir)/omh/events.jsonl"
```

`verdict` is `ok`, `refused`, or your answer: `confirmed` or `declined`. This prints every review, with the model it ran on:

```sh
jq -c 'select(.kind == "review") | {verdict, model, blocking, minor, settled, ms, detail}' "$(git rev-parse --git-common-dir)/omh/events.jsonl"
```

`fix` refused the push over a blocking defect, and with `error` no review came back: `detail` says why. `ship` found nothing that blocks it. A push that went back over minor defects alone, which you [have fixed first](critic.md#have-minor-defects-fixed-first), has the rule `minors` in its own row. `settled` counts the defects that it found again after [you had let them through](critic.md#what-a-review-does-to-the-push), which are in neither other count. [`trace/rows.ts`](../../packages/core/src/trace/rows.ts) defines every row.

## Measuring the trace

The metrics report reads a trace and sets its quests against OMH's targets: their time, OMH's overhead, the check runs, the pushes and more. It is a script in OMH's own repo, not part of the installed plugin, so run it from a clone, after `bun install`:

```sh
bun run --silent omh:report --since 2026-01-31 <your project>/.git/omh
```

- **The directory** is the one found at the top of this page. Name several to get one report over them all. A session that worked in two repos has quests of its own in each.
- **`--since`** keeps the quests that started on that day or later. Without it, the report covers every quest in the trace.
- **A quest that changed nothing**, such as a question, a review or a pull, has a time of its own. The targets for a quest's time, tool calls and overhead leave it out: OMH had nothing to check there, so it would only hide the others. One that only pushed counts in the overhead. Work that a quest pushed counts as a change wherever it was made, such as in another worktree.
- **A small quest** is one whose last review read at most 150 changed lines, added plus deleted. Every file counts, tests and lockfiles too. After a fix, that review reads the whole change again, up to what a remote has, so work from an earlier quest that this push sends out counts as well. What the quest sends out after that review doesn't. A quest has no size when the Critic didn't review it, when git failed, or in an older trace. It then counts in the line above, over every quest that changed something, and not in this one, so `n` is how many small ones the trace shows.
- **A check run that repeated the agent's** is one that OMH made on a tree where the agent had run the check. The line gives how many there were, their time in all, and how much of it someone waited for: the part with no review of the same quest beside it, since the push waits for that review anyway. Only this part is held against the target.
- **A quest that went on after another** began with no prompt from you, when the agent did more work [after a quest's end](../explanation/quest-graph.md#work-after-done). It is a round of the same task, so a line counts these quests and the medians leave them out. Rounds are counted from your last prompt, so `in a second round or later` shows that one prompt led to several, as when the agent was told to fix what each review lists. An older trace doesn't mark them: there the line says 0, and each counts as a task of its own.
- **A commit that no review had read** went out before the Critic had read that exact version in its session. The line first counts them all. Then it counts those whose quest had a review, by how the last one before the commit ended:
  - **refused**: in most cases, the quest had no review left for the fix. [`review.maxPerQuest`](configuration.md#options) allows more, except once you have let a refused commit out: what follows that gets no review.
  - **failed**: that review read nothing, and the quest gets no other. Its row in the trace says why, such as that it ran past `critic.timeoutMs`.
  - **passed**: a later push gets no review, nor does the fix of a check that failed beside that review. Only [`critic.minors`](critic.md#have-minor-defects-fixed-first) changes that, where the review had minor defects.

  The others had no review in their quest by then: the Critic was off, or the push published nothing new or came from [a folder that the session isn't in](../how-to/use-a-worktree.md). Such a push gets no review after a refusal either.
- **A commit sent out over a review** is one that the Critic had refused and you let out. If its check had passed, it isn't among those with no passing check.
- **Reviews** get a line for each model that they ran on. It gives what a review took in time and in model requests, how many refused the push over a blocking defect, how many of those refusals you overruled, and how many reviews never came back. The requests are left out where the trace can't tell which were the Critic's, as when a Scout started beside it. Each model read other changes, so the lines don't say which one is stricter.
- **Missing data** shows as `n/a (no rows)`, never as 0. `n` is how many quests, runs or commits a value comes from.

It prints a Markdown table, ready to post: it names no command, path, session or branch. It names the models that the Critic ran on, without the provider's id, which can be your company's name. `--silent` keeps Bun from printing the command first, which names your directory.
