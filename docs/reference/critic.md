# The Critic

A check finds what your tests look for. So OMH also has a second agent, the Critic, read each change before a quest's first push. It can only read, and the push waits for it.

A review spends tokens of [the model it runs on](configuration.md#models). To go by the check alone, turn it off in OMH's options:

```json
{ "flags": { "critic": false } }
```

The Critic can be wrong, and it can miss things: a push that it let through is checked, not proven right. [Reviews](../explanation/reviews.md) says why it works this way.

## When it reviews

| The push                                                                    | A review                                     |
| --------------------------------------------------------------------------- | -------------------------------------------- |
| A quest's first, whoever made the commits                                   | yes                                          |
| The commit after a refusal                                                  | yes, up to `review.maxPerQuest` in the quest |
| Any later one                                                               | no                                           |
| One that publishes nothing new, such as a tag on a commit that a remote has | no                                           |
| A commit that the Critic has read in this session, and that never went out  | no                                           |
| One from [a folder that the session isn't in](../how-to/use-a-worktree.md)  | no                                           |
| One from your own terminal                                                  | no: OMH doesn't see it                       |

What the agent does after a task has ended counts as [a new quest](../explanation/quest-graph.md#work-after-done), also when you typed nothing. So its push gets a review too, within the limits that page lists.

A question about the push comes after the review, and says what came of it. Only the question [which command checks the project](../how-to/set-the-check.md#answer-omhs-question) comes before.

## What a review does to the push

- **A blocking defect refuses it.** The Conductor fixes it, or leaves it and pushes the same commit again. OMH then asks you.
- **That question says what you would let out**: up to 3 of the blocking defects, how many more there are, and why the Conductor leaves them. Beside a failed check it lists fewer, so that the answers stay in sight. The reason is what the Conductor wrote on its push, as `# leaves …`: OMH doesn't check it, and says so when there is none. If it is cut, the push's command in the session has the rest.
- **The review of a fix** checks first that each defect is closed, and can refuse that commit as well.
- **Your yes to a refused commit ends the reviews of that quest**, even if the push then fails. It also settles the commit's blocking defects: OMH refuses no later push of the session over one of them, unless the change makes it worse, or was meant to fix it and doesn't. The Critic says which defects those are, so it can take one for new and refuse the push over it again.
- **Minor defects don't hold the push, and you decide on them**, unless you [have them fixed first](#have-minor-defects-fixed-first). The Conductor is told to report them and to fix none unless you ask. A line from OMH gives their number. The Critic is asked for 5 at most, the worst first, so a list of 5 may not be all of them.
- **A review that fails or runs out of time doesn't hold it either.** A line says that none came back, and the quest gets no other.
- **Once the quest has no review left, a new commit goes out without one.** A line from OMH, such as `nothing reviewed 3f2a1b9`, says so first, also before a question about the push. The Conductor is told to tell you too. Read such a commit yourself.

## Have minor defects fixed first

If you nearly always ask for the minor defects to be fixed too, set this option. The fix then goes out in the same push, and you don't have to ask:

```json
{ "critic": { "minors": "fix" } }
```

When a review finds minor defects, the push then goes back to the Conductor once, also when nothing blocks it. The Conductor is told to fix what is worth fixing and within the task, and to tell you what it left and why. A line from OMH gives you their number.

- **When it pushes a new commit**, the Critic reads that too, and it goes out unless a defect blocks it. Any minor ones are then yours to decide on, as without the option.
- **When it finds nothing to fix**, it pushes the same commit again, and that goes out. A blocking defect or a failed check beside them is still a question.
- **OMH does this at most once for each prompt of yours**, at the quest's first review. It doesn't for work that the agent goes on with by itself, which could go round after round.
- **It takes a second review**, which counts towards `review.maxPerQuest`. With that at `1`, nothing reviews the fix, and the Conductor is told to say so.
- **A push that you have just let go without a check isn't sent back over them**, since you would be asked twice.

## What it reads

- **The change is what the push would publish**: every commit that no remote has yet, going by your last fetch. It can hold your own commits and the work of earlier quests, but nothing that others merged, and no uncommitted file. After a merge of two published branches, a file that is as one of them has it is left out. After a rebase it is the whole branch again, and at a repo's first push the whole repo. In a clone of a single branch, which `git clone --depth` makes too, a later task reads a pushed branch again.
- **Your words**: the quest's first prompt in full, then your latest 20 prompts and answers to the Conductor's questions, in order, up to 4,000 characters of each. It also gets what you said earlier in the session since its last push, with the same limits.
- **The blocking defects that you let through**, each time you said yes to a refused commit in this session: the latest 20.
- **The defects that the last review sent the push back over**, when this one is of the commit after that.
- **The issue or PR that your prompt names**, opened with your own `gh`. Without `gh`, or for a task kept elsewhere, paste the text into the prompt.
- **The `AGENTS.md` at your project's root**, so what you want every review to look for can go there. A subfolder's own `AGENTS.md` may not reach it: OpenCode adds that one only when the Critic opens a file below it with the `read` tool, and not for a search or a shell command.
- **Not** the Conductor's other messages, nor what you answer the plan agent, nor any other answer of yours to OMH itself.

Two habits help it:

- **Name the issue when all you ask of a new session is to push what is there.** The Critic otherwise doesn't know what the work is for.
- **When you answer a refusal in a new prompt, name the defect that you leave, and not its number.** The review of the fix can get your words without the list.

## What it may read

- **Only what is inside your project, by your permission rules**: those for every agent, and any under `agents.critic`, but not one under `agents.conductor` alone.
- **What your rules deny, it can't do.** OpenCode judges its shell apart from its `read`, so deny the command too, such as `cat *.pem`. Where your rules deny shell commands by default, allow the ones it reads with: `git diff *`, `git log *`, `gh issue view *` and `rg *`. It needs `git diff` for a change over 200 KB.
- **A rule that says `ask` doesn't stop it**, since nobody could answer in its session. Use `deny` for what it must not read.
- **It may not `read` a `.env` file, or `cat` one**, and no rule lifts that.
- **A link in the project that leads out of it is followed**, as OpenCode's own `read` does.

None of these is a lock: see [a file with a secret](../explanation/security.md#a-file-with-a-secret).

## How long it takes

At a model's default effort level, a review of a few lines takes less than a minute, and one of real work about 1 to 3. At `#high`, expect two to three times as long. The limit is `critic.timeoutMs`, 15 minutes by default.

## Pick its model

**How good a review is depends on the model.** On the same commits with known defects, one strong model named more than half of them, and another none. So try yours on a commit whose defect you know.

- **Another model than the one that wrote the change** has other blind spots. Name it in `critic.model`.
- **A higher effort level finds more, and takes longer.** The Conductor's level isn't passed on: with none in `critic.model` or `agents.critic.model`, a review runs at the model's default.
- **Don't use `#persistent`.** OpenCode then tells the model to use a 24-hour budget, and OMH ends the review at `critic.timeoutMs`, long before.
- **With a model or a level that OpenCode doesn't have, every review fails**, and the push goes by the check alone. A line from OMH then says why.
- **To see which model each review ran on**, [read the trace](files.md#reading-the-trace).
