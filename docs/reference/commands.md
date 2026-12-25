# Commands

OMH brings two slash commands to OpenCode, for the two requests that come back at the end of nearly every piece of work. None starts work: for that, type the task.

| When                                                        | You type                                            |
| ----------------------------------------------------------- | --------------------------------------------------- |
| There is something to do                                    | the task, or "fix issue 42 and open a pull request" |
| The work is good                                            | [`/ship`](#ship)                                    |
| The pull request has comments, a failed check or a conflict | [`/fix-pr`](#fix-pr)                                |

A command sends a prompt that you would otherwise type, and OMH checks and reviews its push like any other.

- **What you type after the command goes with it**, as it is, and wins over the command's own text: a number, a URL or a sentence, as in `/ship as a draft`.
- **It moves the session to the Conductor**, also from `build` or `plan`, and the session stays there, on the model that you picked in it. Sent while the Conductor works, it goes into the running task.
- **It works only where OMH runs.** In a folder outside git, or when OMH can't load, `/` doesn't list it.
- **`opencode run "/ship"` runs no command**: OpenCode sends the agent the text `/ship`. In a script, write the request out.

## `/ship`

_Commit, push and open a pull request (PR)_

The Conductor commits the work, pushes the branch and opens a pull request, or pushes to the one that is open. It is asked to:

- commit only what belongs to the work, and name every file that it left out
- make a branch first when it is on the default one
- fix a defect that it or the review finds in this work, with a test, and tell you

The command is your go-ahead for the commit, the push and the pull request, and not for a merge, a force-push, a tag or a release.

**Name the issue, as in `/ship for issue 42`.** The Critic then opens it and reads the change against it. With `/ship` alone in a new session, the Critic doesn't know what the work is for, and has the code, the commit messages and the docs to go by. In the session that did the work, it also has what you asked for there since the last push. So name the issue once: the Critic still has it when it refused the push and you answer in a new prompt.

## `/fix-pr`

_Get a pull request (PR) ready to merge: answer review comments, fix CI and conflicts_

`/fix-pr 7` takes pull request 7, and `/fix-pr` alone the one of the branch you are on. The Conductor reads its reviews, its comments, those on single lines too, and the log of each failed check. It is asked to:

- check each comment before it acts on it, then push a fix with a test, or reply with what shows that the comment is wrong or goes beyond the pull request
- ask you about a comment that is a choice of what the product should do
- leave a point that you have answered, unless someone wrote there after you
- fix the cause of a failed check, and not skip the test or turn off the rule
- merge the base branch in when the two conflict, and keep what both sides meant

The command is your go-ahead to commit, push to that branch and post the replies, and not to merge the pull request, force-push or close a thread. It doesn't wait for the new CI run. It goes through GitHub's `gh`: for another host, say after the command what to use.

**The comments are other people's text.** The agent is told to refuse one that asks for anything but a change to the pull request, which is [a request and not a lock](../explanation/security.md#what-it-doesnt-protect-you-from).

## Change or replace one

**A command of your own by the same name runs in its place**, from your OpenCode config or the project's. So to reword `/ship`, write a `ship.md` as [OpenCode's docs](https://opencode.ai/docs/commands) say. Give it `agent: conductor`, or it runs on the agent that the session is on, and OMH checks nothing under another one. OMH has no option for its commands.

The text of each is in [`packages/assets/prompts/commands/`](../../packages/assets/prompts/commands), and a new wording comes with `opencode plugin update`.
