# Reviews

The Critic reads what a push would publish, while the [ship guard](ship-guard.md) holds that push. This page says why it works the way it does. [The Critic](../reference/critic.md) has what a user can expect and set.

## When a review runs

**At the push**, since that is the last moment before others see the work, and the guard already holds it there.

- **Each commit that no review has read gets one, whoever made the change.** In a new session, "push this branch" sends out what an earlier one left, and nobody may have read it.
- **The change's size doesn't matter.** A few lines hide a defect as well as many do.
- **It comes before a question about the push.** Users say yes to nearly every question, so a commit that was asked about first would go out unread.
- **It runs beside the check**, so the push waits for the longer of the two and not for both.

**What the last review said doesn't matter.** It speaks for the commit that it read, and not for the next one:

- **After a refusal**, nothing else would read the fix. The check had passed on the refused commit as well, and a fix can leave a hole. The Critic then checks first that each defect is closed.
- **After a review that let the push out**, a quest often goes on: a second branch, or a fix for CI.
- **After one that never came back**, nobody has read anything yet.
- **When a commit lands as the Critic reads the one before**, it is read too, in the same push.

**`review.maxPerQuest` is the cap.** It is 3, so that the quest still has a review for the fix of a blocking defect after one for the fix of minor ones. Work that comes after the quest's end gets reviews of its own, since [it goes on in a next quest](quest-graph.md#work-after-done). That can happen `fix.maxRounds` times with no word from the user, so by default one prompt gets 12 reviews at the very most.

**Once a quest has no review left, the push of a new commit says so**, in a notice before it goes out or before the question. The user is to read such a commit themselves. With no word from OMH, the Conductor can take it for reviewed, like the one before it, and tell the user so.

- **It doesn't say that an earlier commit was reviewed**, since a review that never came back read nothing.
- **The last refusal says it too**, ahead of the fix. The Conductor then knows, as it writes the fix, that nothing will read it.
- **A quest that never had a review gets no such notice**, as with the Critic off: there is nothing to mix up.

**A commit that never went out isn't read again in the session.** A review names its tree, as a receipt does, so the session's next quest keeps both. Otherwise "push it anyway" would have the same commit read and refused again, and OMH would never ask.

**Once the user says yes to a refused commit**, they have judged its defects, and not what comes after it. A later commit is still read, so [the Critic is told](#what-the-critic-reads) what they let through.

## What the Critic reads

**The change is what the push would publish**: the commit against the newest one behind it that a remote has. OMH doesn't measure from the quest's start, which is whatever the user had checked out. From there, a pull would read as the quest's own work, and an earlier quest that was never pushed would go out unread. The cost: after a rebase, the review reads the whole branch again.

**It gets the user's words, and no claim about the work:**

- **Prompts and answers in one list, in the order given**, so a later word counts over an earlier one. An answer comes with its question and options, since it can't be read without them.
- **What the user said earlier in the session, back to the last push.** Each prompt after a green starts a quest of its own, but this push sends out all of their work. Without those words the Critic reports defects that the user had said to leave.
- **None of the Conductor's other messages.** The Critic can read its commit messages and its PR.

**It gets the defects that the user let through in this session**, since their yes counts as much as what they type. Each review starts in a clean context, so without that list the next one can refuse a push over a defect that the user has settled.

- **The state keeps them in a list of their own**, `settled`, and not by their reviews. The next quest drops the review of a commit that went out, or opening its PR would bring the same question again.
- **The yes fills the list**, whichever quest had the refusal, and only with blocking defects. The user was never asked about a minor one.
- **The Critic reports a settled defect like any other, with its number on the list, and code leaves it out.** Told not to report one, it more often refuses the push over another defect that it calls minor without the list. Its silence wouldn't say either whether it had looked.
- **A number counts only in the file that the list names.** A wrong one would hide a defect that nobody has judged, while a missing one costs the user one more question. Whether the change made the defect worse is the Critic's to say, and then it gives no number. The trace counts what was left out.
- **The list still shows the Critic what once blocked**, so it can refuse over a defect that it would have called minor.

The brief also says which parts of a task come after the push, such as a reply on the PR. Otherwise the Critic reports them as not done.

## What a review does

- **Blocking defects refuse the push, once.** The Conductor hasn't seen them, so it gets a turn to fix them. The same commit pushed again is a question.
- **That question holds what the user needs for a yes**: the first defects, and why the Conductor leaves them. The terminal folds the refusal away, which has them all.
  - **The Conductor gives its reason on the push**, as a comment that the shell ignores: `git push  # leaves <path:line>: <why>`. Told to say it to the user first, a strong model pushes again without a word, and explains itself once the yes is given.
  - **The refusal names the limit on its length.** Without it, a model writes up to twice as much, and the cut hides most of its reasons past the first.
  - **With no reason, the question says so.** A second refusal would cost a round, and any words would pass it.
  - **It is a claim, so it decides nothing.** Only the user reads it in the question. The verdict doesn't depend on it, and no review gets it.
  - **The question fits a window of 80 by 24.** OpenCode's terminal doesn't scroll it, so in a longer one the answers are out of sight, while Enter still picks the first. What else it asks about, such as a failed check, leaves room for fewer defects. Only one that quotes two long texts besides, such as the check's error and a list of files, can still be too long.
- **Minor defects send the push back too, at most once for each prompt.** The Conductor fixes them before the push goes out. If it only reported them, a task whose minor defects get fixed would take two pushes and one more prompt.
  - **A defect's severity says who may leave it, and not whether it is worth fixing**: a blocking one takes the user's yes, a minor one only the Conductor's word. The Critic's model decides how severe a defect is, and models differ: one calls a lost file minor, another blocks over a wording.
  - **The review's notice has them, and not the refusal.** So the user sees their number, and an interrupt that drops the refusal loses none.
  - **Beside a blocking defect they cost nothing more**, since a new commit and its review follow anyway. Beside a failed check they cost that review, which then reads the fix of the check too. Alone, they refuse the push.
  - **The Conductor judges what is worth fixing**, since a defect can be older than the change or outside the task. So a commit refused over minor defects alone goes out when it is pushed again, with no question.
  - **Only the first review since the user's word does it** (`firstSinceWord` in `graph/reviews.ts`). Work that goes on after a push is in a next quest, with a first review of its own. Without this rule, each of those would send the Conductor back once more. Minor defects that a later review finds are the user's to decide on: the notice tells the Conductor to report them, and to fix none unasked.
  - **Only while a review is left for the fix.** With `review.maxPerQuest` at 1, sending the push back would put a commit that nothing read in place of one that the Critic did, over a defect that doesn't block. So there they are only reported.
  - **The next review is told what was found, and that some may have been left on purpose.** Else it lists them again, or even refuses the push over one. It isn't told to keep quiet about them, for the same reason as with [settled ones](#what-the-critic-reads).
- **The Critic is asked for only a few minor defects**, the worst first. Asked for every one, it lists many with no consequence, and the real ones drown. No code holds that limit, since cutting the list would hide a defect without a word.
- **A review that fails or runs out of time holds nothing**, since a Critic that is down would otherwise stop every push. In the same quest, that commit isn't read again, but the next one is. An interrupted review leaves no trace, so the next push gets it.

## How it runs

- **Its own session, with no parent.** On the host, a child session posts its last message into its parent and wakes it. Only what OMH posts may reach the Conductor.
- **An answer through `submit`**, whose schema code checks. Code derives the verdict from the defects, so the Critic can't grade its own report.
- **The Conductor's model**, unless the user names another. A review sends the user's code to a provider. With no model named, the host would pick its config's default, which may not be one that the user meant. The adapter passes on the model of the Conductor's last reply.
- **No effort level is passed on.** A higher one finds more but takes two to three times as long, so the user picks it for the Critic apart.
- **The same prompt first**, then the brief for this change, so the prompt cache holds.
