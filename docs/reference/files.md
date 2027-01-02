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

`fix` refused the push over a blocking defect, and with `error` no review came back: `detail` says why. `ship` found nothing that blocks it. A push that went back over [minor defects](critic.md#minor-defects) alone has the rule `minors` in its own row. `settled` counts the defects that it found again after [you had let them through](critic.md#what-a-review-does-to-the-push), which are in neither other count. [`trace/rows.ts`](../../packages/core/src/trace/rows.ts) defines every row.

This sums up what the Critic and all subagents, Scouts included, have spent in this repo, in dollars:

```sh
jq -s 'map(select(.kind == "request" and .helper).usd) | add' "$(git rev-parse --git-common-dir)/omh/events.jsonl"
```

OpenCode's own `$` has the subagents' part, and not the Critic's. `0` means that their models have no price in OpenCode, and `null` that none has run here.

To sum a trace up, run [the metrics report](report.md).
