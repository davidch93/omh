# Changelog

Versions follow [Semantic Versioning](https://semver.org). Before 1.0, a minor version may change options or files.

## Unreleased

**OpenCode's terminal UI now shows what the Critic spent in the session, next to OpenCode's own `$`.** That `$` leaves the Critic out, and nothing said so. The sidebar has a line such as `$0.04 spent, not in the $ above`, and the line under the prompt ends in `+ $0.04 Critic`. Add it to OpenCode's `$` for what the session has cost.

- **It starts at the first review after you upgrade.** What earlier reviews cost is only in [the trace](docs/reference/files.md#reading-the-trace).
- **With a model that has no price in OpenCode, as on some subscriptions, nothing is shown.**

## 0.7.0

Tested on OpenCode 2.5.1 and later 2.5 releases, on 2.6 and on 2.7, as v0.6.1. It now loads on a newer 2.x release too, and says that it wasn't tested there. To upgrade, run `opencode plugin update`. One default changed, `review.maxPerQuest`, and one option is gone, `critic.minors`.

**To go back to v0.6.1, you need no new session and no change to your config.** It reads what this version saves for a session.

**Minor defects now go back to the agent once before the push goes out, with no option to set.** Before, they were only reported unless you had set `critic.minors` to `fix`, so having them fixed took one more prompt from you and a second push. Now the agent fixes what is worth fixing and within the task, tells you what it left, and pushes again. OMH does this at most once for each prompt of yours.

- **Expect it at most tasks' first push.** It takes as long as the fix and a second review do, often a few minutes.
- **The option `critic.minors` is gone.** OMH ignores it at either value, so you can leave it in your config or take it out.

**The Critic now reads every commit that it hasn't read, up to 3 in a task.** Before, a task got another review only after a refusal, and 2 at most. So a second branch, a fix for CI, or what came after your yes to "Push anyway?" went out with no review.

- **`review.maxPerQuest` is now `3` by default.** Set it to `2` or `1` for fewer: each review spends tokens of the model it runs on. With `1`, minor defects are only reported, since nothing would read their fix.
- **A prompt that starts a task leads to at most 12 reviews.** What the agent goes on with by itself after a push counts as a new task, up to `fix.maxRounds` times for each prompt of yours. A prompt that first pushes the task before it, as in "push it, then fix the docs", can add up to 3, and **Keep fixing** starts that count afresh.

**OMH now loads on an OpenCode 2 release newer than those it was tested on, and tells you so.** Before, it refused, and each new minor of OpenCode left you with no checks until you had a new OMH. Now the check, the review and the held push go on there, and each session starts with a line such as `OMH ! not tested on OpenCode 2.8.0, so a push may go out unchecked`.

- **Take that line at its word.** The new release may have changed something that OMH needs to see a push. Upgrade with `opencode plugin update` once there is an OMH that is tested there, and the line goes.
- **A script doesn't show it.** `opencode run --agent conductor` stopped with an error on such a release. It now runs with OMH, and prints nothing about it.
- **On OpenCode 3, or a build with no release number, OMH still doesn't load.**

**Your yes to "Push anyway?" now lets out only the commit that OMH asked you about.** Before, a commit that landed while the question was open, such as a fix of your own, went out with that yes, though nothing had checked or reviewed it. OMH now refuses that push and tells the agent to push again, and then judges the new commit as it does any other.

**A push that OMH can't check, because git can't read your files, is now yours to decide.** That happens when something in the project can't be added to git, such as a file that your account can't read, or a folder where `git init` ran and nothing is committed yet. Before, OMH refused each push and told the agent to run the check, which could never help. Now the refusal gives git's reason, so that the agent can fix it. If it can't and pushes the same commit again, OMH asks you.

## 0.6.1

For OpenCode 2.5.1 and later 2.5 releases, for 2.6, and now for 2.7. To upgrade, run `opencode plugin update`, also where v0.6.0 failed to load. No option or default changed.

**OMH now loads on OpenCode 2.7.** v0.6.0 and older don't, so there nothing is checked. To go back to v0.6.0, you need no new session, but you do need OpenCode 2.6 or 2.5.

OpenCode 2.7 gives agents new ways to work, and OMH holds them to what it promised before:

- **The agent can't step out of OMH from a script.** From 2.7, a script can ask OpenCode itself to switch the session to another agent, prompt another session, answer a question of OMH's, or set a command that runs in each new worktree. OMH refuses that to the Conductor and to the subagents that it starts, as it already refused OpenCode's tools for other sessions and for automations.
- **A Scout still only reads.** From 2.7, it opens web pages with a script, which could also send. OMH refuses a request that sends, and a server that a Scout would leave running.
- **A server that a subagent leaves running for you doesn't keep OMH from checking its work.**

## 0.6.0

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.5.0. To upgrade, run `opencode plugin update`. No default changed, and there is one new option, `critic.minors`.

**To go back to v0.5.0, take `critic.minors` out of your config first**, if you have set it. v0.5.0 and older don't load with an option that they don't know, and then nothing is checked. You need no new session: v0.5.0 reads what this version saves for one.

**"Push anyway?" now shows what you would let out, and why the agent leaves it.** Before, when the agent pushed a commit that the Critic had refused, the question named one blocking defect and "(and 8 more)", and often the agent had told you nothing. The question now has a line for each of up to 3 defects, says how many more there are, and gives the agent's reason, or says that it gave none. OMH doesn't check that reason. When OMH asks hasn't changed.

**OMH now says so when nothing reviewed a commit that the agent pushes.** A task gets a limited number of reviews, so a later commit in it can go out without one. Before, OMH often said nothing then, and the agent could tell you that the review had found nothing. You now see a line such as `OMH ! nothing reviewed 3f2a1b9`, before the question if OMH asks you about the push, and the agent is told to tell you. Which commits get a review hasn't changed.

**The Critic now knows which defects you have let through in the session.** Before, when you said yes to a push that it had refused, the next task's push could be refused over the same defect. Each later review in the session now gets a list of them, and says which of the defects it finds are on it. OMH refuses no push over those, unless the change makes one worse, or was meant to fix it and doesn't.

**A new option, `critic.minors`, has minor defects fixed before the push goes out.** It is for you if you nearly always ask for that after a review. With `{ "critic": { "minors": "fix" } }`, a push goes back to the agent once when its review finds minor defects, also when nothing blocks it. The agent fixes what is worth fixing and within the task, tells you what it left, and pushes again. The Critic reads the fix too. OMH does this at most once for each prompt of yours, and [the Critic's page](https://github.com/davidch93/omh/blob/main/docs/reference/critic.md#have-minor-defects-fixed-first) has the rest. Without the option, nothing changes.

**Set it only once this version runs**, since an older one doesn't load with it.

## 0.5.0

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.4.0. To upgrade, run `opencode plugin update`. No option or default changed.

**To go back to v0.4.0, start a new session.** It can't read all that this version saves for a session, so a task in progress there can start over. This version reads what v0.4.0 saved.

**Work that the agent does after a task has ended is now checked and reviewed.** Before, OMH took a task as ended once its push went out, or once a stop found nothing changed. When a command left running then ended and woke the agent, what it changed got no check at its next stop, and its next push went out with no review. Such work now goes on as a new task with the same request.

- **It has a limit**: `fix.maxRounds` times with no word from you, so the agent can't go on for ever. After that, OMH checks each push but no stop, until your next prompt.
- **After "Stop here", OMH checks nothing at a stop until your next prompt**, as before. Nor does it once the session has moved to another folder after a task, since that folder may hold work of your own.
- **What you edit yourself between two tasks is not taken for the agent's**, unless you do so in the moment between its push and its stop.
- **An edit that the agent made just before your prompt is checked too.** Before, the next task could start from the broken file, and its stop then found nothing changed.

**A pull no longer runs the check on what others merged when a dev server is running, or when you have a file of your own uncommitted**, such as notes from before the task. Before, either one had OMH check the pulled commit, and a failure told the agent to fix it.

**What you type while OMH runs the check at a stop is answered at once.** Before, it waited until the check had ended, often for minutes. OMH now ends that run, and checks the files as they are at the next stop. A push still waits for its check, whatever you type.

**A check that OMH ends can clean up first**, such as let go of a lock. Before, OMH killed it at once when you interrupted it or when it ran too long. Now it asks the check to end, and kills what is left after 2 seconds.

**A defect that the Critic describes at too much length no longer costs you the review.** Before, a description of over 400 characters was refused. After two refusals the review was lost, and the push went out on the check alone, even over a blocking defect. OMH now cuts the text, and an `…` at its end shows that some is missing.

## 0.4.0

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.3.0. To upgrade, run `opencode plugin update`. One default changed: `critic.timeoutMs`, below.

**To go back to v0.3.0, start a new session.** v0.3.0 can't read all that this version saves for a session, such as what you answer when the agent asks, so a task in progress there can start over. This version reads what v0.3.0 saved.

**OMH now brings two commands, `/ship` and `/fix-pr`,** for the two requests that come back at the end of nearly every task. Both run on the Conductor, also when you send one from `build`, and their pushes are checked and reviewed like any other.

- **`/ship` commits the work, pushes it and opens a pull request.** It leaves out what doesn't belong to the work, and tells you. In a new session, name the issue, as in `/ship for issue 42`, so that the Critic knows what the work is for.
- **`/fix-pr 7` gets a pull request ready to merge**: it answers the review, and fixes failed checks and conflicts. With no number, it takes the one of your branch. It checks each comment before it acts on it, and replies where one is wrong. It doesn't merge.
- **What you type after a command goes with it** and wins over its text, as in `/ship as a draft`.
- **A command of your own by one of these names still runs in its place.** `opencode run` runs no command. [The commands page](https://github.com/davidch93/omh/blob/main/docs/reference/commands.md) has the rest.

**The Conductor can now start your own subagents, and only the Conductor pushes.** Before, it started Scouts alone, so a subagent in your config or the project's was out of its reach.

- **What a subagent did is checked and reviewed together with the Conductor's own work**, when the Conductor next stops or pushes. A subagent can commit, but OMH refuses its push, its automations and its calls to other sessions. The same holds for one that it starts.
- **OpenCode's `general` stays closed to the Conductor.** To close one of yours too, or for what can go wrong when a subagent commits while a push is judged, see [the known limits](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#known-limits).
- **Subagents of any other agent**, such as `build`, work as before.

**Work that you ask for along with a push now gets a review of its own, whoever did it.** When you answered finished work with "push it, then fix the docs and push that too", the second push could go out on the check alone: when a script had changed the docs, and the Conductor hadn't stopped in between. If the Critic refuses the first push, the rest is still part of the same task, as before.

**A push that waited now says how the wait ended.** Before, a line said that OMH's run of the check or the Critic's review had started, and none said that it had passed. A small model then told you that the push went out before the review, though it had waited.

- **You see one line for each**, as in `OMH ✓ ./check.sh passed on 3f2a1b9` and `OMH ✓ Professor Snape (Critic) read 3f2a1b9 and found nothing that blocks it`. A push that is refused gets none for the part that refused it. It costs no model request.
- **The agent reads that OMH held the push for them**, and a mark on each line of a failing check's output sets it apart from OMH's own words. Before, a small model could follow an instruction that a test printed, as if it were yours.

**A pass no longer counts when something else changed the files while the check ran.** Before, an edit during the run could count as checked, though the check had read the file before it, and a broken commit could go out as passed. The edit could come from a command that the agent sent beside the check, a subagent, another session in the folder, or a command that OpenCode runs in the background.

- **OMH then runs the check again**, at the next stop or push, and that run decides. A check that fixes files itself still counts in one run, and so does one beside a command that changes nothing.
- **When the files change during both of OMH's runs, a push is a question to you**, and it names them. A stop names them too, as in `OMH ! ./check.sh passed, but dev.log changed while it ran, so 3f2a1b9 is unverified`. That is so beside a dev server that keeps writing a file which git doesn't ignore. After such a stop OMH runs the check once each time, not twice. [The known limits](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#known-limits) say how to end that, and which edits OMH can't see.

**A stop no longer starts the check beside the agent's own run of it.** Before, when that run had moved to the background, as with ctrl+b or past its timeout, and the agent stopped to wait for it, OMH started the same check on the same files. Both took longer, and one could fail over a file that the other was writing. Now OMH waits for the agent's run to end, and then runs the check once.

- **A run that never ends, as in watch mode, can leave each stop unchecked**, and OMH doesn't say so. Each push is still judged. [How OMH runs the check](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#how-omh-runs-it) has the details.

**The Critic now hears what you answer when the Conductor asks you something.** Before, it got your prompts alone, so it could refuse a push over a choice that you had just approved in an answer.

- **After a refusal, a defect that you have said to leave is settled**, in a prompt or in an answer to the Conductor. The Critic is told not to report it again.
- **It gets your prompts and answers in the order you gave them**, so your last word counts. Each answer comes with its question and the options you had. What you answer the plan agent or OMH itself isn't among them.
- **It gets more of what you say after your first prompt**: the latest 20 prompts and answers, up to 4,000 characters of each, where it was five prompts of 1,000. If you send several prompts once the work has passed, it gets them all, and not the last one alone. They are kept in [the files on your machine](https://github.com/davidch93/omh/blob/main/docs/reference/files.md).
- **It gets what you type when you approve a plan**, as in "go ahead, but leave CSV out", and a prompt that you send while OMH's own question is open. Before, it got neither, though the Conductor did.
- **It gets what you asked for since the session's last push**, and not for the latest task alone. Each prompt that you send after the work has passed starts a new task, but the push sends out all of them. So after "add an export", "now a footer" and "push it", the Critic read both changes and knew only of the footer. It could refuse the push over something that you had settled in the first prompt. The same goes for what you settle before any work, as in "no CSV" and then "do it".
- **A prompt that you send while a script is at work no longer hides what the script did.** When it followed another prompt, after work that had passed, the script's changes so far could go out with no review.

**"Pull main" no longer has the agent fix what others merged.** Before, OMH checked the files at any stop where they weren't as the task had found them, also right after a pull or a switch to a merged branch, and sent a failure there back to the agent.

- **A stop on a commit that a remote already has runs no check** and says nothing. OMH goes by your last fetch. A merge or a rebase that isn't pushed yet is checked as before, and so is a stop with uncommitted files, with a command left running, such as a dev server, or in a task where the agent has edited files, or OMH has already checked it, with no push that OMH has seen.
- **Work that goes out by a command OMH can't see**, such as `gt submit`, can now miss its check at the stop. [The known limits](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#known-limits) say when.

**The Critic now also reads work from before the task.** Before, a task that changed nothing itself got no review. So when you opened a new session and typed "push this branch", what an earlier session had left, or what you had written, went out on the check alone.

- **Your own commits are read too** when the agent pushes them. What you push from your own terminal isn't, as before.
- **A commit that never went out isn't read again in the same session.** If the Critic refused it, OMH asks you when it is pushed again, also in a later task. Another session does read it again.
- **Name the issue in the prompt.** With only "push this branch" to go by, the Critic doesn't know what the work is for.

**A review now gets 15 minutes by default, not 6.** With a higher effort level in `critic.model`, such as `provider/model#high`, 11 of 25 reviews of real work took longer than 6. A review that runs out of time is lost: the push goes out on the check alone, and the task gets no other.

- **A review that hangs now holds its push for up to 15 minutes.** Esc still ends it at once, and the push with it. To go back, set `critic.timeoutMs` to `360000`. If you have set that option, your value holds.

**The Critic no longer opens your `.env` files.** Before, with no rule of yours against it, a review could read one unasked and send it to the Critic's model. No option turns this off.

- **`read` is refused on `*.env` and `*.env.*`**, the files OpenCode itself asks about by default, and `cat`, `head` and `tail` on any file that starts with `.env`. The Critic can still `read` a `.env.example`.
- **It is no lock**, and it holds for the Critic alone. [What still gets through, and rules for the other agents](https://github.com/davidch93/omh/blob/main/docs/explanation/security.md#a-file-with-a-secret).

## 0.3.0

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.2.0.

**The Conductor is now the default agent.** In a git repo, with OMH installed and no `default_agent` in your OpenCode config, new sessions run the Conductor where they ran `build`. Before, nothing was checked until you picked it, and nothing said so. An older session that never chose an agent moves to it too, such as one you go on with through `opencode run --continue`.

- **To keep `build`, or any other agent**, set `default_agent` in OpenCode's config. One that you have set stays as it is.
- **What your OpenCode config sets for `build` doesn't hold for the Conductor.** A command that you deny only under `agents.build` would now run. Copy such a rule, a model or a prompt to `agents.conductor`, or put the rule in the config's top-level `permissions`, which hold for every agent.
- **The Conductor doesn't start `general` or a subagent of your own**, and it can't schedule an automation, as `build` can: no check sees what is done there.
- **`opencode run` with no `--agent` runs it too**, and there nobody can answer a question from OMH: the run exits 1, and a push that needed your yes is refused. A script that must run another agent names it, as in `opencode run --agent build "…"`.

**In a project where nothing names a check, OMH asks you for it, once.** The first push there asks which command checks the project, and OMH keeps your answer for that repo, in every session and worktree. Before, each stop told you to write a section in `AGENTS.md`, and each push was a question until you did.

- **If the project has no check, say so once.** Its pushes then go out on the Critic's review alone, or on nothing if you turned the Critic off.
- **A check in `AGENTS.md`, or in the `check` option, still comes first.** When OMH can't take the one you named there, the question says why.
- **A stop in such a project costs no model request any more.** One line says that OMH asks at the next push, and none does once you have said that there is no check.
- **To change your answer**, delete `omh/check.json` in the repo's git directory: [the configuration page](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#answer-omhs-question) has the details.

**Ask for work "in a new worktree", and OMH checks it there.** The Conductor now makes the worktree with OpenCode's own tool and moves the session into it. OMH follows a session that moves, also one that you move yourself with `/worktrees` or `/cd`. Before, nothing told the Conductor that a session can move, so it used `cd`, and no check run or review covers work done that way.

- **OMH refuses a task's first push from a worktree that the session isn't in**, and tells the Conductor to move the session there. Before, each such push was a question to you. Now only a second one is.
- **The session stays in the worktree when the task is done**, so your next task goes on there. `/cd <folder>` takes it back.
- **A new worktree has no installed packages**, so the check can fail there until they are: [the configuration page](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#work-in-a-git-worktree) says what else it lacks.

**Upgrading is now one command, `opencode plugin update`.** To get there, change the version in OMH's entry in your OpenCode config one last time, to `github:davidch93/omh#stable`. Do that by hand: `plugin add` would add a second entry, and OpenCode would keep running the old version. [The README](https://github.com/davidch93/omh#upgrade) says where to run the command.

- **OMH still never upgrades by itself.** With `#stable`, OpenCode's `/plugins` says when there is a new release. With a version, as in `#v0.2.0`, OMH stays on that one.
- **An option that an earlier version had no longer stops OMH from loading**, so there is nothing to take out before you upgrade. These do nothing now: `small`, `riskPaths`, `nudge`, `guards`, `mask`, `budget`, `plan`, `flags.mask`, `flags.card`, `flags.escalate` and `flags.budget`. The last to go are `plan`, which OMH never used, and `flags.budget`, which could only turn off the count of a task's tokens and cost in the trace.

**The rest of this version:**

- **Nothing changes in how the Conductor runs a task**, but for a project that restricts shell commands and a repo that two accounts share, both below. This version takes out what no task could reach: a budget that never stopped anything, a check after each step of a plan, and host calls that no feature made.
- **The Conductor is no longer told to tick the boxes of a plan file.** OMH never read them.
- **OMH's own run of the check needs your permission, as the Conductor's does.** Earlier versions ran the check at a stop or a push without asking, also where your OpenCode config denies the command or asks about it. Now a rule that allows it changes nothing, one that asks shows you OpenCode's prompt, and one that denies it keeps the check from running. The work is then unverified: a line at the stop names the command, and a push is a question to you. If your config restricts shell commands, allow the check: [the configuration page](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#in-a-project-that-restricts-shell-commands) shows how.
- **Only your account can read OMH's files.** They hold your prompts and the end of each check run, and on a machine with other accounts, earlier versions let those read them. Now they can't, and in a repo where you already use OMH, that holds from its next start there. **In a repo that two accounts share, OMH now works only for the one that used it there first**: give each a clone of its own. [The files page](https://github.com/davidch93/omh/blob/main/docs/reference/files.md#who-can-read-them) has the details.
- **A shell command of a Scout or the Critic no longer reads outside your project unasked.** Their `cat` and `rg` could open any file that you can, also where OpenCode refused the same file to their `read`. Now a path outside the project asks OpenCode's `external_directory` permission, as `read` does. With no rule of yours, a Scout still reads there without a prompt. The Critic reads only inside the project. A link in the project that leads out of it is followed, as OpenCode's own `read` does.
- **What your OpenCode config denies, it denies the Critic too.** Earlier versions let the Critic read a file that you had denied to every agent. A rule that says `ask` still doesn't stop it, since nobody could answer in its session: use `deny`. If your config denies shell commands by default, allow those that the Critic reads with, such as `git diff *` and `rg *`.
- **A question from OMH now shows its text in OpenCode's web app.** On OpenCode 2.6 the app showed only the answers, such as "Push" and "Don't push". On 2.5.1 it still shows no question at all.
- **What OMH tells you of a review names the Critic's character**, as in `OMH ✓ Professor Snape (Critic) read 3f2a1b9 and found …`, and so does a question that says what a review found. What the agent reads still says "the Critic", and each agent's id is as before.
- **To go back to v0.2.0, start a new session.** v0.2.0 sets aside the state that this version saved for a session, so a task in progress there starts over. This version reads what v0.2.0 saved.

## 0.2.0

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.1.7.

**Before you change the version, take these options out of OMH's entry in your OpenCode config:** `small` first, then `riskPaths`, `nudge`, `guards`, `mask`, `budget`, `flags.mask`, `flags.card` and `flags.escalate`. With one of them left in, OMH doesn't load, and nothing is checked. `flags.budget` stays. Of those that go, only `small` was of use: `flags.escalate`, off by default, stopped a task without asking you once its fix rounds were spent, and the others did nothing.

- **The Critic is on by default, and reads every change.** A second agent now reads what a task's first push would publish, whatever its size, and refuses the push over a blocking defect. That takes less than a minute for a few lines, about 1 to 2.5 for real work, and tokens of the model it runs on. To go by the check alone, as before, set `flags.critic` to `false`.
- **The commit after a refusal is reviewed too.** The Critic checks first that each defect is closed, and it can refuse that commit as well. The one after it goes out on the check alone, and the Conductor is told to say that nothing reviewed it. Before, a task got one review, so the fix of a refusal went out unread. To go back to that, set `review.maxPerQuest` to `1`: that option did nothing until now.
- **The Critic runs on the Conductor's model, unless you name another.** With `critic.model` left out, earlier versions used OpenCode's default. That could be another model than the one you picked, and with no provider signed in, a free one that OpenCode hosts. How much a review finds depends on the model: [the configuration page](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#pick-the-critics-model) says how to pick one.
- **The trace names the model of every review**, also when you name none.
- **`critic.model` and `scout.model` take an effort level**, as OpenCode's own config does: `provider/model#high`. Before, a level in `critic.model` made every review fail.
- **An agent of your own called `critic` becomes OMH's**, now that the Critic is on. OpenCode no longer lists yours, it can only read, and its prompt goes into each review. Rename it, or turn the Critic off.

## 0.1.7

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.1.6. No option changed. To upgrade, change the version in the `plugins` entry of your OpenCode config.

- **A list of commands no longer counts as your project's check.** Where the Checks section of `AGENTS.md` gives several, earlier versions ran only the first, such as `npm ci`, and let a push out when that one passed. Now such a section names no check, so a stop ends with "no check it can run" and each push is a question. To fix that, join the commands with `&&`, or put them in a script. The same goes for commands in several blocks or in inline code, and for the other sections that OMH reads.
- **Nor does a check that can pass when it fails**, such as `npm test; echo done`, `npm test || true` or `npm test | grep fail`, in `AGENTS.md` or in the `check` option. One that ends in `2>&1 | tail -50` still counts: OMH runs it without that end. Earlier versions took the exit code of `tail`, so a push could go out over a failing check. [The configuration page](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#write-it-alone) has the rule.
- **OMH repeats a check joined by `&&` less often.** The Conductor's own run now counts wherever a run of a single command does, and also when the check starts with a `cd`, as `cd web && npm test` does.
- **OMH runs the check in the environment of the Conductor's last command**, with the Python or Java you activated before you started OpenCode. Earlier versions used that of OpenCode's server, which another terminal may have started, so the check could fail there and pass for the Conductor.
- **After a refusal by the Critic, only the blocking defects are to be fixed.** The refusal used to list the minor ones too, and the Conductor often fixed those unasked. Now they come apart from it, with a line that you see, and are yours to decide on.
- **The Critic is asked for at most 5 minor defects, the worst first**, and for faults in what the code does before wording and missing tests. Earlier versions asked for every one, and got up to 17.
- **When you have said to push in spite of a failing check, the Conductor knows how.** It is told to push the same commit again, and OMH then asks you. Before, it could take the refusal as final and send you to push by hand. And when the check ran out of time, the question no longer says that it failed.

## 0.1.6

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.1.5. No option changed. To upgrade, change the version in the `plugins` entry of your OpenCode config.

- **A push that sends another branch or tag is refused.** OMH checks the commit that is checked out. Earlier versions judged only that one, so `git push origin main other` also sent `other`, with no check, no review and no question. That happened once in a real task. Now the Conductor is told to check out each branch and push it alone. The same goes for `--all`, `--tags` and `--mirror`, and for a tag made in the same command as its push. A tag on the checked-out commit can still go out with it.
- **A commit and its push in one command are always refused**, so the Conductor pushes in a second one. In a project with no check, earlier versions asked you about a commit that did not exist yet.
- **With the Critic on, it reads a push before OMH asks you about it.** Earlier versions asked at once, over a failed check, no check or a file you keep uncommitted, and your yes sent the change out unread. The question now says what the review found. A push from another worktree still gets no review.
- **Minor defects wait for you.** The Conductor is told to report them, and to fix none unless you ask. And the Critic no longer takes the push, or a pull request that comes after it, for work left undone.
- **A Scout is held to its rules in more places.** On OpenCode 2.6 with `experimental.full_codemode` on, its script could start a session that pushed unchecked. A tool from another plugin that asks for no permission is now refused to a Scout, even where your config allows it. And a session's own permissions, which an app such as OpenCode's desktop one can set, no longer lift OMH's rules.

## 0.1.5

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.1.4. No option changed. To upgrade, change the version in the `plugins` entry of your OpenCode config.

- **A push behind another command is held like any other.** Earlier versions read only a command's first words, so `env -u VAR git push` or `timeout 60 git push` went out with no check, no review and no question. That happened once in a real task, right after OMH had refused the push. `gh pr create`, `glab mr create` and a `ship.patterns` entry of two words or more are now found the same way.
- **So is a commit.** In `uv run git commit … && git push`, earlier versions judged the commit before the new one, and the new one could go out unchecked. Now the Conductor is told to commit first and push in a separate command.
- **`echo git push` now counts as a push.** OMH can refuse it, and once it runs, the task can end as shipped with nothing pushed.
- **Some pushes still can't be seen**, such as `bash -c 'git push'` or one inside a script. [The known limits](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#known-limits) list them.

## 0.1.4

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.1.3. No option changed. To upgrade, change the version in the `plugins` entry of your OpenCode config.

- **A push sent beside a commit that still runs is refused.** OpenCode runs the commands that an agent sends together side by side. When the Conductor sent `git commit` and `git push` that way, earlier versions could judge the commit before the new one. If that one had passed, the new commit went out with no check and no question. Now the Conductor is told to push again once the commit has finished, and OMH judges the new commit. The same goes for `gh pr create`, and for a push beside another command that moves `HEAD`, such as `git pull`.
- **Two cases stay open**: a push sent just before the commit, and a commit left running in the background. [The known limits](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#known-limits) describe both.

## 0.1.3

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.1.2. To upgrade, change the version in the `plugins` entry of your OpenCode config.

- **A second agent, the Critic, can review a change before its first push.** It is off by default: set `flags.critic` to `true`, and `critic.model` to a strong model. It reads a change of over 3 files or 100 lines, with your prompts and the GitHub issue or pull request they name. A blocking defect refuses the push, and the Conductor fixes it or tells you why not. [The configuration page](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#the-critic) says what it reads, how long it takes and what it can miss.
- **If your config already sets `flags.critic` to `true`, reviews start with this version.** v0.1.2 accepted that option, `critic.model`, `critic.timeoutMs`, `small.files` and `small.lines`, and did nothing with them.
- **A Scout refuses shell lines that got past its read-only rules.** In v0.1.2, `export GIT_EXTERNAL_DIFF=…; git diff`, `PATH=…; ls` or a `find` with its `-exec` split by quotes could run any program. A line with a variable, a `$(…)` or a loop is now refused.
- **A Scout can read a GitHub issue or pull request**, through your own `gh`. It can no longer run `find` over the whole disk or your home directory.

## 0.1.2

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6, as v0.1.1. No option changed. To upgrade, change the version in the `plugins` entry of your OpenCode config.

- **A check that ran in another folder no longer counts.** v0.1.1 could take a `cd` into a path that the shell expands, such as `cd ~/..` or `cd "$DIR/.."`, for one into your repo. If the check passed there, a push could go out with no question.
- **OMH repeats the check less often.** It now counts the Conductor's own run when `git status`, `diff`, `log`, `show`, `add` or `commit` follows on the same line, when the line starts with `set -o pipefail`, and after a `cd` into the repo's root that ends in `;` or a new line.
- **After a check that fails, the git commands that follow it on such a line don't run**, a `git commit` included. After one that passes, they run as typed.
- **"Stop here" reaches the Conductor.** In v0.1.1, its last reply could say that it was still waiting for the check.

## 0.1.1

For OpenCode 2.5.1 and later 2.5 releases, and for 2.6. On 2.6, v0.1.0 does not load. To upgrade, change the version in the `plugins` entry of your OpenCode config.

- **OpenCode 2.6**: OMH loads on it, and does there what it does on 2.5.
- **OMH's questions show in the terminal.** In v0.1.0, "Still red" and "Push anyway?" never appeared in an open session, while OMH waited for your answer. OpenCode drops such a question when a plugin asks it, on 2.5 and 2.6 alike ([opencode#68534](https://github.com/anomalyco/opencode/issues/68534)), so OMH now has the terminal read it again.
- **The Conductor can't start or prompt another session.** OpenCode 2.6 lets an agent's script do both without asking you, and OMH checks nothing in a session on another agent, not even a push.
- **A Scout runs no script**, on 2.5 either. In a project that allows every tool it could, and on 2.6 such a script can start a session that pushes.
- **On OpenCode 2.6, a check that takes over 10 minutes runs twice**, however high `checkTimeoutMs` is. OpenCode then moves the Conductor's own run to the background, so OMH runs the check itself at the stop, and the two can overlap.

## 0.1.0

The first release, for OpenCode 2.5.1 and later 2.5 releases.

- **The Conductor**: a primary agent that does the work with OpenCode's own tools, and is the only one that edits.
- **Scouts**: OpenCode's `explore` agent, made read-only, with a model of its own if you set one.
- **The check at each stop**: OMH counts the Conductor's own passing run of your project's check, and runs it only when there is none for the files as they are. A failing check goes back to the Conductor for up to three rounds, then OMH asks you.
- **The ship guard**: a push or a pull request by the Conductor goes out only if the check passed on that commit, or you said yes.
- **The trace**: every quest is recorded in the repo's git directory, and nothing is committed to the project.

Some options are accepted and do nothing yet. The configuration page has [the known limits](https://github.com/davidch93/omh/blob/main/docs/reference/configuration.md#known-limits).
