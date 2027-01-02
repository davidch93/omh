# The Critic

A check finds what your tests look for. So OMH also has a second agent, the Critic, read each change before it is pushed. It can only read, and the push waits for it.

A review spends tokens of [the model it runs on](configuration.md#models). To go by the check alone, turn it off in OMH's options:

```json
{ "flags": { "critic": false } }
```

The Critic can be wrong, and it can miss things: a push that it let through is checked, not proven right. [Reviews](../explanation/reviews.md) says why it works this way.

## When it reviews

| The push                                                                    | A review                                                                    |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| One of a commit that it hasn't read in this session, whoever made it        | yes, up to `review.maxPerQuest` in the quest, 3 by default                  |
| One past that number in the quest                                           | no                                                                          |
| One that publishes nothing new, such as a tag on a commit that a remote has | no                                                                          |
| A commit that the Critic has read in this session, and that never went out  | no, unless [it is an old one](../explanation/reviews.md#when-a-review-runs) |
| One from [a folder that the session isn't in](../how-to/use-a-worktree.md)  | no                                                                          |
| One from your own terminal                                                  | no: OMH doesn't see it                                                      |

What the agent does after a task has ended counts as [a new quest](../explanation/quest-graph.md#work-after-done), also when you typed nothing. So its push gets a review too, within the limits that page lists. With `review.maxPerQuest` at `0`, nothing is reviewed, and no line says so.

A question about the push comes after the review, and says what came of it. Only the question [which command checks the project](../how-to/set-the-check.md#answer-omhs-question) comes before.

## What a review does to the push

| The review                 | This push                                                       | The same commit again              |
| -------------------------- | --------------------------------------------------------------- | ---------------------------------- |
| finds a blocking defect    | is refused, and the Conductor fixes it or says why it leaves it | OMH asks you                       |
| finds only minor defects   | goes back once, [for a fix in the same push](#minor-defects)    | goes out                           |
| finds nothing              | goes out                                                        |                                    |
| fails, or runs out of time | goes out, and a line says that no review came back              | isn't read again in the same quest |

"Goes out" holds when the check passed too: [the ship guard](../explanation/ship-guard.md#the-order-of-the-rules) has the rest.

- **The question says what you would let out**: up to 3 of the blocking defects, how many more there are, and why the Conductor leaves them. Beside a failed check it lists fewer, so that the answers stay in sight. The reason is what the Conductor wrote on its push, as `# leaves …`: OMH doesn't check it, and says so when there is none. If it is cut, the push's command in the session has the rest.
- **The review of a fix** checks first that each defect is closed, and can refuse that commit as well.
- **Your yes to a refused commit settles its blocking defects**, even if the push then fails: OMH refuses no later push of the session over one of them, unless the change makes it worse, or was meant to fix it and doesn't. The Critic says which defects those are, so it can take one for new and refuse the push over it again. A later commit still gets its review.
- **Once the quest has no review left, a new commit goes out without one.** A line from OMH, such as `nothing reviewed 3f2a1b9`, says so first, also before a question about the push. The Conductor is told to tell you too. Read such a commit yourself.

**The hash in a line about a review is the commit's tree**, which `git log` doesn't show by itself. This lists both, the commit first: `git log --format='%h %t %s'`. In a line about the check, it is the tree of your files at that moment, which differs when the commit left something out.

## Minor defects

<a id="have-minor-defects-fixed-first"></a>

When a quest's first review finds minor defects, the push goes back to the Conductor once, also when nothing blocks it. The Conductor is told to fix what is worth fixing and within the task, and to tell you what it left and why. A line from OMH gives you their number. The Critic is asked for 5 at most, the worst first, so a list of 5 may not be all of them.

- **When it pushes a new commit**, the Critic reads that too, and it goes out unless a defect blocks it. Any minor ones are then yours to decide on: the Conductor is told to report them, and to fix none unless you ask.
- **When it finds nothing to fix**, it pushes the same commit again, and that goes out. A blocking defect or a failed check beside them is still a question.
- **OMH does this at most once for each prompt of yours**, or **Keep fixing** to a check that stays red, and only at a quest's first review. It doesn't for work that the agent goes on with by itself, which could go round after round.
- **The fix takes a second review**, which counts towards `review.maxPerQuest`. With that at `1`, nothing would review the fix, so the push isn't sent back: the Conductor only tells you about them.
- **A push that you have just let go without a check isn't sent back over them**, since you would be asked twice.

## What it reads

- **The change is what the push would publish**: every commit that no remote has yet, going by your last fetch. It can hold your own commits and the work of earlier quests, but nothing that others merged, and no uncommitted file. After a merge of two published branches, a file that is as one of them has it is left out. After a rebase it is the whole branch again, and at a repo's first push the whole repo. In a clone of a single branch, which `git clone --depth` makes too, a later task reads a pushed branch again. Of a lockfile, the Critic gets only the name and the number of lines.
- **Your words**: the quest's first prompt in full, then your latest 20 prompts and answers to the Conductor's questions, in order, up to 4,000 characters of each. It also gets what you said earlier in the session since its last push, with the same limits.
- **The blocking defects that you let through**, each time you said yes to a refused commit in this session: the latest 20.
- **The defects that the last review sent the push back over**, when this one is of the next commit in the same quest.
- **The issue or PR that your prompt names**, opened with your own `gh`. Without `gh`, or for a task kept elsewhere, paste the text into the prompt.
- **The `AGENTS.md` at your project's root**, so what you want every review to look for can go there. A subfolder's own `AGENTS.md` may not reach it: OpenCode adds that one only when the Critic opens a file below it with the `read` tool, and not for a search or a shell command.
- **Not** the Conductor's other messages, nor what you answer the plan agent, nor any other answer of yours to OMH itself.

Two habits help it:

- **Name the issue when all you ask of a new session is to push what is there.** The Critic otherwise doesn't know what the work is for.
- **When you answer a refusal in a new prompt, name the defect that you leave, and not its number.** The review of the fix can get your words without the list.

## What it may read

- **Only what is inside your project, by your permission rules**: those for every agent, and any under `agents.critic`, but not one under `agents.conductor` alone.
- **What your rules deny, it can't do.** OpenCode judges its shell apart from its `read`, so deny the command too, such as `cat *.pem`. Where your rules deny shell commands by default, allow the ones it reads with: `git diff *`, `git log *`, `gh issue view *` and `rg *`. It needs `git diff` for a change over 200 KB, which doesn't fit its first message.
- **A rule that says `ask` doesn't stop it**, since nobody could answer in its session. Use `deny` for what it must not read.
- **It may not `read` a `.env` file, or `cat` one**, and no rule lifts that.
- **A link in the project that leads out of it is followed**, as OpenCode's own `read` does.

None of these is a lock: see [a file with a secret](../explanation/security.md#a-file-with-a-secret).

## How long it takes

At a model's default effort level, a review of a few lines takes less than a minute, and one of real work about 1 to 3. At `#high`, expect two to three times as long. The limit is `critic.timeoutMs`, 15 minutes by default.

## What it costs

**What the Critic spends isn't in OpenCode's `$`**, since each review runs in a session of its own. So OMH shows it next to that `$`, as the sum of this session's reviews:

- **In the sidebar**, a section `Critic` says `$0.04 spent, not in the $ above`.
- **Under the prompt**, `+ $0.04 Critic` follows OpenCode's own `$`. OpenCode hides the sidebar in a terminal of 120 columns or fewer, so there you see only this one.

Add the two for what the session has cost. The amount grows with each request that a review finishes, so one that holds the push counts too, and so does what a review did before it ran out of time. It starts at the session's first review, and a fork starts its own.

**With no amount there, the Critic hasn't spent anything that OpenCode has a price for.** Either nothing was reviewed yet, or the model has no price in OpenCode, as on some subscriptions. [The trace](files.md#reading-the-trace) has each request's tokens also then.

## Pick its model

**How good a review is depends on the model.** On the same commits with known defects, one strong model named more than half of them, and another none. So try yours on a commit whose defect you know.

- **Another model than the one that wrote the change** has other blind spots. Name it in `critic.model`.
- **A higher effort level finds more, and takes longer.** The Conductor's level isn't passed on: with none in `critic.model` or `agents.critic.model`, a review runs at the model's default.
- **Don't use `#persistent`.** OpenCode then tells the model to use a 24-hour budget, and OMH ends the review at `critic.timeoutMs`, long before.
- **With a model or a level that OpenCode doesn't have, every review fails**, and the push goes by the check alone. A line from OMH then says why.
- **To see which model each review ran on**, [read the trace](files.md#reading-the-trace).
