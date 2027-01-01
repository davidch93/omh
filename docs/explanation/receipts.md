# Receipts

A receipt is one recorded run of the project's check. The ship guard lets a commit out on a passing one. This page says why the rules for a run are strict, and how OMH knows [which command is the check](#which-command-is-the-check). [The check](../reference/check.md) has the forms themselves: what a user may write, and which lines of the agent's count.

**A receipt holds** the command, the exit code that the host reported, the check that it was a run of, and the tree it speaks for.

**The rule behind every other one:** what OMH can't read never counts. A miss costs one more run, and a false pass lets a broken commit out.

## Which tree a run speaks for

- **A pass speaks for the tree it left**, so a check that fixes files vouches for the fixed ones.
- **A failure speaks for the tree it started on.** A fixer such as pre-commit fails because it fixed something, and the tree that it left is still to be checked.
- **On one tree, a pass outweighs a failure**, also a later one (`receiptOn` in `graph/quest.ts`). So a flaky check counts as passed once it has passed.

The tree is the git tree id of the work tree as it would be committed: untracked files in, ignored files out. OMH hashes it from a copy of the index, so it never touches the real one. The copy matters: from an empty index, git leaves out a tracked file that `.gitignore` matches, and the hash could never equal the commit's.

**A pass that changed files counts only if nothing else was at work.** The check may have read a file before another program's last edit, and nothing tells that edit from a fix of the check's own. At work is any call that can change a file, of any session in the folder, and any shell in the background (`at-work.ts`). OMH's helpers only read, so they don't count. A pass on a tree that didn't move needs no such care.

OMH can't see an editor, a program outside OpenCode, or an edit that is undone before the check ends.

## Which of the Conductor's runs count

Only a run that the Conductor makes itself, at the root of the repo, or of the worktree that the session is in. A subagent runs while the Conductor edits, so its run may have tested other files, and a run in a subfolder may be another check.

Then `gate/check-line.ts` reads the command line. The exit code has to be the check's own, and [the table of forms](../reference/check.md#which-of-the-agents-runs-count) says which lines pass that test. The reasons:

- **A pipe into `tail` counts in full**, since the adapter turns `pipefail` on for it. `tail` reads all its input, so it can't cut the check short, as `head` or `grep -q` can.
- **With another command beside the check, only a pass counts.** A failure may be the other command's.
- **Only git commands that read or record the work may follow it.** OMH joins them with one `&&`, so none of them runs after a failure. With an `add` or a `commit`, the tree must be the one that the line started on, since a commit's hook can rewrite files that the check never saw.
- **A line that can change the shell, or skip the check, counts for nothing.** After an `export` or a `cd` elsewhere it may be another check, and after a `||` it may not have run.

A run in the background, one past its timeout and one that was interrupted have no exit code, so they never count.

## OMH's own runs

OMH runs the check itself, at a stop or a push, only when no receipt matches the tree.

- **It runs the check alone**, through `sh` with no `pipefail`. So a check that can hide its exit code, as `npm test || true` does, is no check.
- **It needs the permission that the Conductor's run needs.** The command often comes from the repo's own `AGENTS.md`, and a run that asks nobody would start what the user's rules deny. The adapter asks the host's `shell` permission as the Conductor, so one rule, or one "always", covers both. It also asks for what the host's shell tool passes over, such as an `export`. For a line that is more than plain commands, it asks for the whole line too.
- **A run that wasn't allowed gives no receipt**, and the work is unverified. At a push that is a question at once: sending the Conductor to run the check would ask for the same permission again.
- **A run past `checkTimeoutMs` is a failure**, with no exit code. Unlike the Conductor's, it was OMH's to end, so the work is known not to have passed in time.
- **A pass that something else disturbed is made once more**, since most often the disturbance is over by then. There is no third: a dev server that logs into the work tree disturbs every run. After a stop that ended this way, OMH makes each run once until a stop has a result again, or the quest has ended.

## Which command is the check

OMH takes the `check` option, then the command that `AGENTS.md` or `CLAUDE.md` names, then the user's own answer.

- **A list of commands is no check.** The first is no safe guess, since it often only installs or formats. Running them all isn't either: some lists hold a choice, a watch mode or a test against a real server.
- **A receipt counts only for the check it was a run of.** When the check in `AGENTS.md` changes, the tree changes with it. The user's answer and the `check` option are in no tree, so without this rule a pass of an earlier check would let out a commit that the new one never saw.

### When nothing names one

- **OMH asks, and doesn't guess.** Only the user knows the command. A `test` script from a `package.json` could pass and prove little.
- **It asks only at a push.** Many tasks end with none, and in `opencode run` nobody can answer.
- **The first option keeps nothing.** OpenCode's TUI marks the first one, so a bare Enter picks it. "No check in this project" there would turn the check off for good.
- **The answer is no yes to the push.** With a command, the push is judged like any other. With "no check", it still waits for the Critic's review.
- **What the project names wins over the answer.** It is the team's, and stays right when the answer grows old.
- **OMH never takes the answer back by itself.** A mistyped command exits 127, and so does a check whose tool isn't installed yet. So a failure of a kept check names its file, and the Conductor can delete that when the answer is no command. That only leads back to the question.
