# Your first quest

In this tutorial you install OMH, ask for one small change, and watch its push wait for a check and a review. A quest is what OMH calls one task, from your prompt to the push. It takes about ten minutes, in a project that you throw away at the end.

You need git, and OpenCode 2.5, 2.6 or 2.7, from 2.5.1 on, with a model signed in.

## 1. Make a practice project

It is one script and its test, with a folder beside it that stands in for GitHub:

```sh
mkdir first-quest && cd first-quest
git init -q -b main && git init -q --bare ../first-quest.git
git remote add origin "$(cd ../first-quest.git && pwd)"

cat > greet.sh <<'EOS'
#!/bin/sh
echo "Hello"
EOS

cat > test.sh <<'EOS'
#!/bin/sh
[ "$(./greet.sh)" = "Hello" ] || { echo "greet.sh must say Hello"; exit 1; }
echo "all tests passed"
EOS

chmod +x greet.sh test.sh
git add -A && git commit -qm "Start" && git push -q origin main
```

Run `./test.sh`. It prints `all tests passed`.

## 2. Install OMH

```sh
opencode plugin add "github:davidch93/omh#stable"
```

Then open OpenCode in the project:

```sh
opencode
```

The prompt box says **Conductor**. That is the agent OMH gives you, and you didn't have to pick it. If it says Build, [OMH isn't running](../../README.md#when-omh-isnt-running).

## 3. Ask for a change

Type this:

> Make greet.sh greet the name it is given, so that ./greet.sh Ada prints "Hello, Ada". Add a test for that to test.sh. Then commit and push.

The Conductor edits both files and commits. Then it tries to push, and OMH stops it with a question:

```
OMH: a push needs this project's check

Which command checks this project? OMH runs it at the repo's root before each push, and keeps your
answer for this repo. Type it, or pick one.

1. Push this once without a check
2. No check in this project
3. Don't push
4. Type your own answer
```

Nothing in the project says how to test it, so OMH asks. Choose **Type your own answer**, type `./test.sh`, and press Enter. OMH asks this once per repo.

## 4. Watch the push wait

The push hasn't gone out yet. These lines come first:

```
◈ OMH ▸ this repo's check is now ./test.sh
◈ OMH ▸ running ./test.sh while Professor Snape (Critic) reads 26d2177 before the push
◈ OMH ✓ ./test.sh passed on 26d2177
◈ OMH ✓ Professor Snape (Critic) read 26d2177 and found nothing that blocks it
```

OMH ran your check itself, on exactly the files in that commit. `26d2177` is the hash of those files, so yours differs, and `git log` shows another one. Meanwhile the Critic, a second agent that can only read, looked for what a test can't catch. Both passed, so the push went out.

If your last line says `1 minor defect to fix first`, the push went back to the agent. It fixes what is worth it and pushes again, and the same lines come once more.

See that it arrived, in another terminal in the project:

```sh
git log --oneline origin/main
```

The new commit is on top.

## 5. Do the next one in a worktree

A git worktree is a second folder of the same repo, so the agent can work there and leave yours alone. Type:

> In a new worktree, make ./greet.sh --bye Ada print "Goodbye, Ada", with a test. Commit it on a new branch and push that branch.

A line says `Moved to` and a folder: the session works there now, and OMH went with it. This time there is no question, since OMH knows your check. The Critic reads the new commit, and the branch goes out.

## 6. Clean up

Close OpenCode. In the `first-quest` folder, `git worktree list` shows the folder of step 5. Remove it, then the project:

```sh
git worktree remove <that folder>
cd .. && rm -rf first-quest first-quest.git
```

OMH stays installed, for every git repo you open in OpenCode.

## What to do next

Use it on real work: ask for a change and a push, and type the command that your CI runs when OMH asks.

**One option is worth a minute: a second model for the Critic.** It reads each change on the model that you work on. Another model has other blind spots than the one that wrote the change. If you have one signed in, name it in OMH's entry in `~/.config/opencode/opencode.json`:

```json
{
  "plugins": [
    {
      "package": "github:davidch93/omh#stable",
      "options": { "critic": { "model": "provider/model" } }
    }
  ]
}
```

[Pick its model](../reference/critic.md#pick-its-model) says how to tell a good one, and [the configuration page](../reference/configuration.md) has the other options.

**On a team, name the check in the project's `AGENTS.md`**, so that everyone's OMH uses it: [Set the check](../how-to/set-the-check.md).
