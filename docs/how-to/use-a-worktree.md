# Work in a git worktree

A worktree is a second folder of the same repo, so an agent can work there and leave yours alone. OMH checks the folder that the session is in. When the session moves, its quest goes on in the new folder: OMH runs the check there, and the Critic reads the change there.

## Move the session

Any of these does it:

- **Ask the Conductor**, as in "do this in a new worktree, and open a PR". It makes the worktree and moves the session.
- **`/worktrees`** in OpenCode's TUI makes a new worktree and moves the session into it. **`/cd <folder>`** moves it into one that you already have.
- **`opencode run --worktree "…"`** starts a new session in a new worktree.

A move that you make while OMH runs the check waits for the check to end.

**A `cd` in a shell command doesn't move the session.** No check run there counts, and no review reads the change. So OMH refuses a quest's first push from such a folder, and tells the Conductor to move the session. If it pushes from outside again, OMH asks you, and your yes sends the commit out with no check and no review. A push from another repo is that question at once.

## Set up what the new folder lacks

A worktree that OpenCode makes is under OpenCode's data folder. It lacks:

- **What git ignores**, such as installed packages or a `.env` file. The check can fail until they are there, so ask for the install first. OpenCode can also run a startup script of the project's in each worktree it makes.
- **A branch.** It starts on a detached `HEAD`, so the Conductor has to make a branch before it can open a PR.
- **Work you haven't committed.** It stays in the folder you came from.
- **OMH, if a project config that git doesn't track installs it.** Keep OMH's entry in your global config.

## Go back

The session stays in the worktree, so your next task goes on there, on the same branch. `/cd <folder>` takes it back. Do that before you remove the worktree, since no command runs in a folder that is gone.
