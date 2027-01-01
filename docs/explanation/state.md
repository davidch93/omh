# State on disk

OMH keeps a quest's state, the user's answer about the check and a trace in one directory. This page says why it is built that way. [Files](../reference/files.md) says what each file holds about the user's work.

| Path under `<git-common-dir>/omh/` | Holds                                                     | Owner                    |
| ---------------------------------- | --------------------------------------------------------- | ------------------------ |
| `runs/<session>.json`              | the session's quest, saved at every transition and update | `runtime/store.ts`       |
| `check.json`                       | the user's answer to which command checks the project     | `gate/kept-check.ts`     |
| `events.jsonl`                     | the trace, one row per event                              | `trace/file.ts`          |
| `debug.log`                        | one line per host hook, only with `OMH_DEBUG=1`           | the adapter's `debug.ts` |

`<git-common-dir>` is what `git rev-parse --git-common-dir` prints, made absolute and resolved through links (`paths.ts`).

## Where it is

- **In the git directory, and not in the project**: state never shows in a diff, a tree hash or a commit. OMH commits nothing to the project, no specs, plans or memory.
- **In the common one**: in a linked worktree `.git` is a file, so a literal `.git/omh/` breaks. All worktrees of a repo share one common directory.
- **The user's answer is here too, and not in `AGENTS.md`**: an edit that nobody asked for would show in the next diff.

## Who can read it

The files hold the user's prompts and the end of each check run. So the directory is for the user's account alone, and one module, `files.ts`, makes every file and directory, since a mode left out shows nowhere.

[Git's copies of the changed files](../reference/files.md#who-can-read-them) keep git's modes, since closing them would break a repo that two accounts share.

## The quest's state

- **Saved at every transition**, so a quest goes on after a restart. A write is atomic: a temp file, fsync, then rename.
- **A file that OMH can't use is set aside** under [another name](../reference/files.md). So an upgrade never fails on old state, and no save overwrites it.
- **Its lists have a cap**, because the runner writes the whole state at every update: `review.maxPerQuest` for the quest's reviews, and `QUEST_LIMITS` in `graph/quest.ts` for the others. A dropped receipt costs a repeat run, and a dropped review a repeat review, never a verdict.
- **Old run files are removed** at the next start. Each session leaves one, and nothing tells OMH that a session is closed.

### When a session moves to another worktree

The host loads one instance of OMH per folder, and a session's hooks reach the instance of the folder it is in. The quest is the session's, so the next instance reads it here and goes on. What must outlast a move is therefore in the state, and not in memory.

- **The quest keeps its start tree.** At most that costs a check run or a review of a file that is the user's.
- **Where OMH last looked stays behind**, so [work after the quest's end](quest-graph.md#work-after-done) goes on in no next quest there. The state names the folder it was saved from, which tells the next instance that the session has moved.
- **Two instances share no lock**, and each save writes the whole state. If their updates of one quest overlap, one is lost. A move never causes that, since the host makes it between two steps of a run or once a stop's work is done. What is left is a Scout still at work in the old folder, whose usage reports are running totals: the next one makes up for one that is lost.
- **A move to another repo leaves the quest behind.** The next prompt starts a new one there, and until then a push is a question.

## The trace

The trace is a log, not a database.

- **Append-only rows**, each written whole in one small append, so sessions at work at once never mix their lines. A reader skips a line that is no row, and counts it.
- **A row names its edge by `from`, `on`, `to` and its note**, not by a place in the table. An old row still names the right edge after the table changes.
- **Totals so far in each transition, and a row at each start**, so a quest that nothing closes still has its time and cost.
- **A `prompt` row for each prompt to an open quest, without its text**, so a reader can tell the time a quest waited for the user from the time it worked.
- **A write never fails its caller.** The runner writes a move's row after it saves the move and before it runs the effects, so a throw there would leave a quest at `verify` with no run of the check. At the ship guard, a throw would refuse a push that passed.
