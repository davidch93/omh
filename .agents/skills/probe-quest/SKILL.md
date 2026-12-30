---

name: probe-quest
description: Shows what OMH does at each event of a quest (prompts, edits, stops, commits, pushes, a red check, the Critic's defects, the user's answers) by running this checkout's OMH on the fake host in seconds, and finds which orders of events behave otherwise than on another commit. Use it to answer "what does OMH do when…", to reproduce a bug in a quest, a check, a review or a push, and to look for regressions in a change under graph/, runtime/, gate/, ship/, review/ or verify/. Run it before you trace the code by hand or write a throwaway test.
---

# Probe a quest

```sh
bun .agents/skills/probe-quest/scripts/probe.ts critic=block prompt edit commit push push stop
```

It starts OMH as a user gets it, in a new git repo with a remote, and plays the events in order. Under each event it prints what OMH recorded, ran, said and asked. `#1` stands for a tree or a commit.

## Events

Each is one argument, so quote one with a space in it. The Conductor's:

- `edit` changes `a.ts`, and `edit:<path>` another file, with the edit tool.
- `commit`, `push` and `check` run `git add -A && git commit`, `git push` and the check, `./check.sh`.
- `sh:<command>` runs any other command in its shell, for real unless OMH refuses it.
- `stop` ends its run, and `stop:waiting` does while a subagent is still at work.

Everyone else's:

- `prompt` or `prompt:<text>` is the user's next prompt.
- `user:<command>` runs in the repo unseen by OMH: the user's own edit, or a pull.

What holds from there on, each at its first value until you set it:

- `check=pass` or `check=fail:<output>`
- `critic=pass`, `minor`, `block`, `fail` or `worse`: it finds nothing, a minor defect or a blocking one, or never answers. With `worse` it reports a blocking defect again that the user has let through.
- `answer=yes`, `no` or `<option id>`, to each question of OMH's
- `remote=ok` or `no`, which rejects a push

OMH's notice after a stop wakes the Conductor, so a real run has one more `stop` after it. `--options '{"critic":{"minors":"fix"}}'` sets OMH's options, and `--text` prints each notice, question, refusal and brief in full.

## Look for a regression

Name the commit before the change, and let `any<n>:` stand for every order of `n` events from a list:

```sh
bun .agents/skills/probe-quest/scripts/probe.ts --against "$(git merge-base origin/main HEAD)" \
  critic=block prompt edit commit push any3:prompt,edit,commit,push,stop push stop
```

It plays each order on both, counts the ones that differ by outcome, and shows an example of the first three kinds. 125 orders take about a minute. Without `--against` it counts outcomes, and `UNREAD` marks a push that went out with no review of its tree. `--json` prints every order for a filter of your own.

- **Say first what should differ.** An order that differs where the change promised nothing is the finding. None that differs, not even where the change should show, means that these events don't reach it.
- **Then vary what your orders hold fixed**, since the bugs that got past a first search sat there: two prompts in a row, a prompt right after a green stop, `stop:waiting`, a refusal answered in the next quest, `remote=no`, an edit or an uncommitted file of the user's (`user:echo x > notes.md`), a red check beside a defect, and an option at another value (`review.maxPerQuest`, `fix.maxRounds`, `critic.minors`).
- **Turn a finding into a test** beside the code, with the helpers of `@omh/core/testing`.

## What it can't show

It has one session, one folder, and calls that run one after another. For a worktree, two calls side by side or a prompt during a check, write a test with `startOmh()`. And the fake host does what `host/port.ts` promises: whether OpenCode does too is for a [host check](../../../docs/how-to/check-an-opencode-release.md#add-a-check).
