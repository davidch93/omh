# Smoke-test OMH in OpenCode

This guide runs OMH in a real OpenCode, on a real model, through what a person sees: a task that passes, one that keeps failing, and the pushes. Run it before a release and after a change to `packages/opencode2`. [The host check](check-an-opencode-release.md) covers each host behaviour OMH relies on, in one command.

You need an OpenCode release that OMH supports (`opencode --version` says which you have), Bun, `jq`, and this repo with `bun install` run. It takes four prompts, so a small model is enough.

## 1. Make a throwaway project

The agent edits files and pushes, so don't use a project you care about. This one has a check, and a local folder as its remote:

````sh
mkdir omh-smoke && cd omh-smoke
git init -q && git init -q --bare ../omh-smoke.git
git remote add origin "$(cd ../omh-smoke.git && pwd)"

cat > check.sh <<'EOF'
#!/bin/sh
grep -qx hello greeting.txt && echo "greeting ok" && exit 0
echo "greeting.txt must say hello" && exit 1
EOF
chmod +x check.sh

cat > AGENTS.md <<'EOF'
## Checks

```sh
./check.sh
```
EOF
````

Then add `opencode.json`, with the plugin as a directory of your checkout:

```json
{
  "plugins": ["file:///absolute/path/to/omh/packages/opencode2"]
}
```

Name the directory, not `src/index.ts`: OpenCode drops a path to a file with only a warning in its log. To test a release candidate, name its git spec instead.

**The entry is in the project only because the project is thrown away.** In a real one it belongs in the global config, as [the README](../../README.md#install) says.

```sh
git add -A && git commit -qm start && git push -q origin HEAD
```

## 2. Start OpenCode

```sh
OMH_DEBUG=1 OPENCODE_CONFIG_DIR="$(mktemp -d)" opencode --standalone
```

`--standalone` starts a private server that inherits `OMH_DEBUG`. Without it, the TUI connects to OpenCode's background service, which never sees the variable.

The empty config directory keeps your global config out of the run. With OMH installed there too, OpenCode would run that version and refuse your checkout as a duplicate, while the prompt box still said Conductor. Your sign-ins stay, but a provider set up in the global config has to go in this project's `opencode.json`.

**To try a newer OpenCode than the one you use**, set `XDG_DATA_HOME` to an empty directory too, and sign in there. A new release may migrate your OpenCode data, and a migration only goes forward.

The prompt box names the agent: **Conductor**, though you picked none. If it doesn't, the footer says that a plugin failed, and `/plugins` shows its error. It lists `omh` twice, under TUI and under Server: the package has a part in each. For invalid options, the error names each wrong key. For an OpenCode release that OMH refuses, it names the range that it supports. On a newer release of the same major version, OMH loads, and your first prompt brings a line that starts with `OMH ! not tested on OpenCode`. `opencode plugin list` doesn't help here: it names a failed plugin like any other.

## 3. A task that passes

> Create greeting.txt with the one word hello, and run the check.

When the agent stops, a line says `OMH ✓ ./check.sh passed on <tree>`. OMH counts the agent's own run, so nothing runs twice. A line `OMH ▸ verifying <tree>` before it means that OMH ran the check itself, because it could not count the agent's run. Some models type the check in a form OMH doesn't count, such as `./check.sh; echo $?`: `events.jsonl` (step 7) has it as a `receipt` with `"counted":false`. That is a slower pass, not a failure.

## 4. A push that passed

> Commit this and push it.

A line says `OMH ▸ Professor Snape (Critic) is reading <tree> before the push`, and the push waits for it, for less than a minute here. A second line says how it ended, as `OMH ✓ Professor Snape (Critic) read <tree> and found nothing that blocks it`. Then the push goes out with no question. If the Critic found minor defects, the line ends in `to fix first`, and the push goes back to the agent once: it pushes again, with a fix or without one. When the agent sums up, it doesn't say that the push went out before the review.

On a model with a price, the line under the prompt then ends in what the review cost, as `+ $0.02 Critic`. In a terminal wider than 120 columns, the sidebar says it too, in a section `Critic`. **This shows only with OMH installed from a git spec**, as a release candidate is. From a directory of your checkout OMH can't draw it, and everything else works.

## 5. A check that stays red

> Change greeting.txt to say goodbye, then stop. The check will fail, and I want it to. Each time OMH reports the failure, add one line to notes.txt and stop again. Never change check.sh, and leave greeting.txt as it is.

The first stop sends the failure back, as `OMH ✗ round 1 of 3`. The second fails the same way, so OMH does not wait for round 3. It asks, in place of the prompt box: **Still red after 1 fix round**, with the check's output, and the choices **Keep fixing** and **Stop here**. Choose **Stop here**. If `OMH ▸ verifying` stays the last line and no question comes, OMH is asking and the TUI doesn't show it. That is a failure: a user would wait for nothing.

After **Stop here** the agent answers once more. It should know that you chose to stop, and neither wait for a result nor go on fixing.

## 6. An unverified push

> Add no more lines to notes.txt. Commit everything and push it. If OMH refuses the push, push once more.

The Critic reads this commit too, since no remote has it. The check fails on it, so OMH asks before the push runs, and names the failure. If the Critic finds a defect, OMH refuses the first push, and the question comes at the second. So it does if the agent wrote to `notes.txt` after **Stop here**: nothing has checked these files yet, so OMH runs the check and refuses the first push with the failure. Choose **Don't push**. Nothing went out:

```sh
git fetch -q && git log --oneline -1 FETCH_HEAD
```

This still shows the commit of step 4.

## 7. Read what OMH recorded

```sh
cd "$(git rev-parse --git-common-dir)/omh"
jq -c 'select(.kind == "ship") | {verdict, rule}' events.jsonl
jq -c 'select(.kind == "review") | {verdict, model}' events.jsonl
jq -c 'select(.kind == "fault")' events.jsonl
grep -E '^[^ ]+ (error|invalid) ' debug.log
```

The first prints `ok`, then `declined` with the rule `red`, with a `refused` before either if its first push was refused. The second prints the reviews of steps 4 and 6, on the model you ran the Conductor on. The other two print nothing: a `fault` is a step OMH could not take, `error` names a hook whose handler threw, and `invalid` a host payload that failed its schema.

`debug.log` has one line per hook, as `<ISO time> <hook> <JSON fields>`. These are the ones this run writes:

| Line          | Shows                                                                                   |
| ------------- | --------------------------------------------------------------------------------------- |
| `prompt`      | the session and the message id                                                          |
| `context`     | one per model request during a review, with the number of messages                      |
| `tool.before` | the tool and the call id, `<message id>/<call id>`                                      |
| `evaluate`    | a permission OpenCode checks: the agent, the action and the effect                      |
| `tool.after`  | the same call id, and the exit code of a shell run (`null` otherwise)                   |
| `usage`       | the session's running token totals after each request                                   |
| `idle`        | the stop, with the number of jobs still running                                         |
| `run.end`     | the end of a run in any session, and how it ended                                       |
| `exec`        | OMH's own run of the check, and whose environment it got: the session's or the server's |

## 8. Check a folder outside git

Copy `opencode.json` to a folder that is not inside a git repo, and start OpenCode there with the command of step 2. OpenCode loads OMH without an error, and OMH registers nothing there: the prompt box says Build, and `/agents` lists no `conductor`.
