# The ship guard

The guard reads each push and PR command of the Conductor before it runs, and judges the commit that the command would send. This page shows how it decides, and why.

```mermaid
flowchart TB
  push(["the Conductor pushes"]) ==> one
  one["<b>1. The commit</b><br/>can OMH tell which one?"]
  two["<b>2. Your check</b><br/>on that commit"]
  three["<b>3. The Critic</b><br/>reads the change"]
  out(["<b>the push goes out</b>"])
  each["<b>refused each time</b><br/>until OMH can tell"]
  once["<b>refused once</b><br/>so the Conductor can fix it"]
  ask(["<b>OMH asks you</b>"])

  one ==>|"yes"| two
  two ==>|"passed"| three
  three ==>|"nothing blocks it"| out

  one -->|"no"| each
  two -->|"failed"| once
  three -->|"blocking defect"| once
  once -->|"the same commit again"| ask
  ask -->|"you say yes"| out

  classDef step fill:#F3F1EA,stroke:#16163A,color:#16163A
  classDef proof fill:#FFB224,stroke:#16163A,color:#16163A
  classDef held fill:#FF8A7A,stroke:#16163A,color:#16163A
  class push,one,two,three step
  class out proof
  class each,once,ask held
```

The thick line is a push that goes well, and coral means that OMH holds the push. OMH runs the check only when no run speaks for the commit yet, and a [review](reviews.md) that is due goes on at the same time. Some pushes go straight to the question, as the table below says. And [minor defects](#when-a-review-changes-the-verdict) can send a push back once too, but the same commit then goes out with no question.

**Refuse or ask?** One rule decides: the guard refuses when the Conductor can settle it, and the refusal names how. It asks when only the user can.

## The order of the rules

The first one that applies wins (`ship/verdict.ts`), and `rule` is the name in the trace. "Refused once" goes by the quest for `elsewhere`, and by the commit for every other.

| The push                                                                    | Verdict                                                                              | `rule`               |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------- |
| comes from a subagent                                                       | refused                                                                              |                      |
| comes from a folder whose commit git can't read                             | refused                                                                              | `unreadable`         |
| follows a command that moves `HEAD`, in its line or its step                | refused                                                                              | `commit-first`       |
| also sends another commit                                                   | refused                                                                              | `other-commit`       |
| names a branch or tag that git can't read                                   | refused                                                                              | `unreadable`         |
| sends the commit that this quest sent last                                  | goes out                                                                             |                      |
| comes from a session with no quest                                          | a question                                                                           |                      |
| has a passing receipt                                                       | goes out, after the review                                                           |                      |
| has a failing receipt                                                       | a question, but refused once first when the fix is in files that the push leaves out | `red`, `uncommitted` |
| comes from another worktree of the repo                                     | refused once, then a question                                                        | `elsewhere`          |
| comes from another repo                                                     | a question                                                                           | `elsewhere`          |
| is in a project with no check, by the user's word                           | goes out, after the review                                                           | `no-check`           |
| is in a project whose check nothing names                                   | OMH asks for the command                                                             | `no-check`           |
| comes while git can't hash the work tree                                    | refused once with git's reason, then a question                                      | `no-receipt`         |
| leaves out files that changed in the quest                                  | refused once. Then a question if the check has run in the quest, else OMH runs it    | `uncommitted`, `red` |
| leaves out only files from before the quest                                 | OMH runs the check. A pass is a question, a failure is refused as below              | `uncommitted`, `red` |
| has no receipt                                                              | OMH runs the check. A failure is refused, and the same commit again is a question.   | `red`                |
| is left with no result, since the run wasn't allowed or files kept changing | a question                                                                           | `no-receipt`         |

### When a review changes the verdict

A review that is due runs before a push goes out, and before a question:

| It finds             | The push                      | The same commit again   | `rule`   |
| -------------------- | ----------------------------- | ----------------------- | -------- |
| a blocking defect    | refused                       | a question              | `review` |
| only minor defects   | refused, once for each prompt | as the first table says | `minors` |
| nothing, or it fails | as the first table says       | as the first table says |          |

Beside a failed check, or files that the check wrote and the commit leaves out, one refusal holds both, with the rule `red` or `uncommitted`. [What a review does](reviews.md#what-a-review-does) says why. A push that is refused for another reason gets no review yet, unless it was waiting for OMH's own run of the check.

## Why it judges the commit at `HEAD`

A receipt, a review and the user's yes all speak for one commit, the one that is checked out.

- **It goes by the commit's tree, not the work tree**, so an uncommitted fix can't vouch for a broken commit.
- **A commit and a push in one line are refused.** The guard reads `HEAD` before the line runs. In `git commit -am x && git push` it would judge the commit before the new one, which often has a pass.
- **So is a push sent beside a commit**, while the commit runs. A commit left in the background holds the pushes of one later step too, since no hook hears of its end. The host runs the calls of one step side by side, so `HEAD` can still name the old commit. The guard doesn't wait for the other call, because the host never reports back on one whose permission the user rejects.
- **So is a push that sends another commit**, as `git push origin main other` or `--tags` does. Judging several would take a check run on a tree that isn't checked out.
- **So is a name that git can't read yet**, as in `git tag v1 && git push origin v1` or `"$BRANCH"`.

These refusals come before every question. A yes there would be to a commit that nobody could read.

### When a commit lands while the push waits

It can be the Conductor's, sent right after the push, or the user's own fix. So the guard reads `HEAD` again after each wait, before the push can go out:

- **After OMH's run of the check, a review, or the user's answer on which command is the check**, it judges the commit that is there now. A failed run or a blocking defect refuses the push whatever has landed.
- **After a yes to "Push anyway?"**, it refuses the push if `HEAD` now has another tree, with the rule `commit-first`. The yes then settles nothing, and the next push is judged on the new commit. OMH doesn't ask about that one at once: a second question right after a yes reads like the first.

## Why it refuses once, and then asks

- **The Conductor has not seen the failure.** It can often fix it, so a failed run comes back with the end of its output, and a blocking defect with its reason.
- **A second refusal would protect nothing.** The user can push from their own terminal. Refusing for good would only teach them to push outside OMH.
- **Over a failed check, the refusal says that the same commit pushed again is a question** only for a user who has already said to push. Said to every Conductor, it would turn each red push into a question, and [users say yes to nearly every one](reviews.md#when-a-review-runs). A blocking defect in the same refusal is news to the user, so the refusal then leaves that out.
- **Over blocking defects, it says so to every Conductor**, unless the check failed too. That is where it asks for [the reason to leave them](reviews.md#blocking-defects-refuse-the-push-once), which the user reads in the question.

## Why it holds some pushes that passed nothing

- **Another worktree.** OMH works in the folder that the session is in: only runs there give receipts, and only those files are the Critic's to read. The Conductor can move the session, so the first refusal names the folder and the move.
- **Files that were there before the quest.** A run of the check reads the work tree, so while the commit leaves part of it out, no run speaks for that commit. The quest's own files, such as a forgotten `git add`, are the Conductor's to commit. The user's `notes.md` is not, so the user is asked.
- **A work tree that git can't hash**, such as one with a file that the account can't read. No run of the check counts then, so the refusal gives git's reason in place of asking for a run. What is in the way may be the Conductor's to take away or the user's own, so it comes once, and then the user is asked. OMH doesn't leave the file out of the hash, since the check may have read it.
- **Files that changed in the quest but aren't the Conductor's**, such as notes that the user edits meanwhile. The guard can't tell, so it refuses a commit over its files once, and then asks.

## Smaller rules

- **The commit that a quest sent last goes out again unasked.** Most PRs are opened by a push and then `gh pr create`, each in its own call. The next quest doesn't know of a yes to a failed check or to files left out, so a PR for such a commit is a question again there.
- **Whatever OMH starts at a push also ends in a text**: a notice, or the refusal when the check failed or the review blocks. A notice of a pass says that OMH held the push. Otherwise a model takes a review that it read of as started for one still to come, and tells the user that the push didn't wait. No notice says that the push went out, since something else may still refuse it.
- **A push piped into `tail` runs with `pipefail`**, or a failed push would end its quest as `shipped`. That takes bash, zsh or ksh as the `SHELL`, and a line that ends in the push, with no other pipe.
- **A push counts wherever it stands in a command**, as in `env -u A git push`. Any program can run another, and a list of those is never complete. So `echo git push` counts too, which is cheaper than a push missed.
- **A guard that fails refuses.** The adapter catches a handler's error and lets the call run, so the guard turns its own into a refusal.

## What it is not

**It is a guardrail for the Conductor, and no security boundary.** It reads shell lines only, and splits one as the shell does, but it expands and runs nothing. Of the commands that move `HEAD` it knows only git's own, so in `npm version patch && git push` it judges the commit before the new one. [What the guard can't see](../reference/known-limits.md#what-the-guard-cant-see) lists the pushes that get past it.
