# Spike: tool hooks, exit codes and tree-hash cost

This page records what spike #5 measured on OpenCode 2.5.1 on 2026-12-13, and what OMH does with it. It asks two things. Can OMH see check runs and block pushes using only the stable tool hooks? Is a tree hash at every stop cheap enough? Both answers are yes, with the limits below. The [architecture](../architecture.md) explains where receipts and the ship guard fit.

## Verdict

| Question                          | Answer                                                                                                                                                                        | Verdict         |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `execute.after` on the shell tool | It carries the exit code, the combined output and the run time. A timeout, a signal, an interrupt or a background run reports none, but a hook can raise the timeout.         | go, port change |
| Call ids                          | One id runs from `execute.before` to `execute.after`, but it is the model provider's id, which can repeat in a session. The id and the message id together are unique.        | go, port change |
| Pipes                             | `cmd 2>&1 \| tail -40` reports `tail`'s exit code, and nothing marks the pipe. With `set -o pipefail` put before it, the pipe reports the command's own (#16).                | go, port change |
| A throw in `execute.before`       | It fails only that call. The model reads the message verbatim and the session carries on.                                                                                     | go              |
| Awaiting in `execute.before`      | The call waits, including for a question to the user. If the user interrupts meanwhile, the hook is never told.                                                               | go, port change |
| Tool names                        | `shell`, plus `edit`, `write` and `patch` for edits. The working directory does not carry from one call to the next. An automation can run a shell command without the hooks. | go, gap (#23)   |
| Tree hash                         | 100 ms p50 on 12 K files and 149 ms on 16.8 K, from a copy of the index. A stale stat cache makes every hash a full one.                                                      | go              |
| Linked worktrees                  | `--git-common-dir` resolves to the shared directory, and `omh/` is writable there.                                                                                            | go              |
| Packaging                         | The config's `plugins` list takes an npm spec, a git spec or a directory. The SDK is `@opencode/plugin`.                                                                      | go              |

## How it was measured

- **Host**: OpenCode 2.5.1, the Homebrew `opencode-v2` formula, which installs the binary as `opencode`. Hardware: macOS on an Apple M1 Pro with an APFS SSD. Tools: git 2.56.1 and Bun 1.4.5.
- **A private server**: each run started `opencode serve --hostname 127.0.0.1 --port 0`. Its data, state, cache and config homes (`XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME`, `OPENCODE_CONFIG_DIR`) sat in a temp root, so the user's own OpenCode was never touched.
- **A stub model**: a local OpenAI-compatible server answered each request with the next scripted tool call, the same approach as 4.13's end-to-end tests. No real model was called, and every run was repeatable.
- **A probe plugin**: it logged every payload that the two tool hooks received, with timestamps. It could also throw, sleep, ask the user or raise the call's timeout, depending on a marker in the command. The timeout runs in section 1 used `opencode run --standalone` with the same private homes.
- **Tree-hash runs**: on generated and cloned repos in a temp directory, never in the user's checkout.

The spike code is not committed. These are the parts the evidence rests on:

```jsonc
// opencode.json of the probe project
{
  "model": "stub/stub-model",
  "providers": {
    "stub": {
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:<port>/v1", "apiKey": "stub-key" },
      "models": {
        "stub-model": {
          "capabilities": { "tools": true },
          "limit": { "context": 300000, "output": 32000 }
        }
      }
    }
  },
  "plugins": [{ "package": "file:///<root>/probe", "options": { "out": "<root>/hooks.jsonl" } }]
}
```

```ts
// probe/index.ts, condensed
export default {
  id: "omh-spike-probe",
  async setup(ctx) {
    await ctx.tool.hook("execute.before", async (p) => {
      note({
        hook: "execute.before",
        tool: p.tool,
        id: p.id,
        messageID: p.messageID,
        input: p.input,
      });
      if (p.input.command?.includes("probe:throw"))
        throw new Error("PROBE REFUSAL: a push needs a receipt for this tree");
      if (p.input.command?.includes("probe:sleep")) await sleep(1500);
      if (p.input.command?.includes("probe:raise")) p.input = { ...p.input, timeout: 5000 };
      if (p.input.command?.includes("probe:form")) {
        const form = await ctx.session.form.create({
          sessionID: p.sessionID,
          title: "Probe: let this command run?",
          fields: [{ key: "go", type: "boolean", title: "Run it?" }],
        });
        // poll ctx.session.form.get until it is answered; throw if the answer is no
      }
    });
    await ctx.tool.hook("execute.after", (p) => note({ hook: "execute.after", ...p }));
  },
};
```

## 1. What `execute.after` carries for a shell call

The shell tool's input is `{ command, workdir?, timeout?, background? }`. Its timeout defaults to 120,000 ms. The hook receives the call's fields and either `status: "completed"` with `result`, or `status: "error"` with `error`. A completed shell call carries a structured `result.output`:

```json
{
  "tool": "shell",
  "id": "stubcall_1",
  "messageID": "msg_26dadebda001o3Fb6Il5oH6Iew",
  "status": "completed",
  "input": { "command": "printf 'out\\n'; printf 'err\\n' >&2; exit 3" },
  "result": {
    "output": { "exitCode": 3, "wallTimeSeconds": 0.004, "output": "out\nerr\n" },
    "metadata": { "status": "completed", "truncated": false, "exit": 3 },
    "content": [
      { "type": "text", "text": "out\nerr\n" },
      { "type": "text", "text": "Exit code: 3" }
    ]
  }
}
```

| Case                                          | What `execute.after` reports                                                                                                                                                                                                                                                |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The command exits                             | `exitCode`, `output` with both streams as one string, and `wallTimeSeconds` timed to the millisecond.                                                                                                                                                                       |
| A long output (`seq 1 300000`, 1.9 MB)        | `exitCode: 0`, and `output` cut to 11,129 characters: the first and last 1,000 lines around `[lines 1001-299000 of 300000 cut (1.9 MB); full output saved to …]`. `fullOutputPath` names the whole output, a file under the host's data home.                               |
| A timeout (`sleep 3; …; exit 5`, timeout 1 s) | The command moves to the background. The hook fires once, at the timeout, with `exitCode: null`, a `shellID` and `wallTimeSeconds: 1.01`. The real exit code (5) arrives later only in a `<background-result kind="shell">` notice in the session, which no tool hook sees. |
| A signal (`kill -KILL $$`)                    | `exitCode: null` and `signal: "SIGKILL"`. The model reads "Exit code: 137 (SIGKILL)".                                                                                                                                                                                       |
| The user interrupts (`sleep 20`)              | `status: "error"`, `error.metadata.interrupted: true`, and no exit code.                                                                                                                                                                                                    |
| `background: true`                            | It fires at once with `exitCode: null` and a `shellID`. The exit code (4) arrives later, in the same kind of notice.                                                                                                                                                        |

So a receipt can rest on `execute.after` alone: an exit code, an output whose end is intact, and a duration. A timeout, a background run, a signal or an interrupt reports no exit code, so none of them is ever a receipt.

**A hook can raise the timeout.** The plugin layer hands the hook a copy of the call, then copies its `tool` and `input` back once the hook resolves (`Promise.resolve(hook(t)).then(() => { n.tool = t.tool; n.input = t.input })` in the 2.5.1 bundle), and the tool runs with the input the hooks leave. The host's own plugins rely on this: the one that repairs `bash` to `shell` (section 6) rewrites `tool` in the same hook. The shell reads `input.timeout || 120000` and does not cap it. The probe raised the timeout of one call and left a second call as the model sent it:

```text
execute.before shell stubcall_1  timeout 1000, probe sets 5000  sleep 2; echo raised; exit 7
execute.after  shell stubcall_1  timeout 5000  exitCode 7     wallTimeSeconds 2.032
execute.before shell stubcall_2  timeout 1000, left alone       sleep 2; echo control; exit 7
execute.after  shell stubcall_2  timeout 1000  exitCode null  wallTimeSeconds 1.016  shellID sh_26dca2c61…
```

The model read "Exit code: 7" for the first call, and "Command moved to the background" for the second.

Without this, a check that outlives the default 2 minutes gives no receipt, and OMH runs it a second time at the stop. That costs the check's whole run again on every round, and breaks M1's exit test that no check runs twice on one tree (#1). So `onToolBefore` now lets a handler return a `timeoutMs` for a shell call, and #16 returns `checkTimeoutMs` for the Conductor's run of the check, the limit OMH's own run has anyway. Only a check past that limit, or one the agent sends to the background, still gives no receipt.

The time between the two hooks overstates the run. For a session's first call it was 184 ms against a reported 9 ms, and for the next call 9 ms against 4 ms. So the host's `wallTimeSeconds` is the run time to record.

## 2. Call ids

`execute.before` and `execute.after` carry the same `id` for a call. But that id is whatever the model provider put in its `tool_calls` (`stubcall_1` from the stub), not one the host minted. When the stub answered every step with `call_0`, two different calls in one session both arrived as `call_0`:

```text
execute.before shell call_0 msg_26db01d28001CtIMujcr6Y2zmz   echo first
execute.after  shell call_0 msg_26db01d28001CtIMujcr6Y2zmz   exitCode 0
execute.before shell call_0 msg_26db01eb3001MAcR9bBMGs7POL   echo second
execute.after  shell call_0 msg_26db01eb3001MAcR9bBMGs7POL   exitCode 0
```

`messageID`, the assistant message that made the call, tells them apart and is the same in both hooks. A provider that numbers calls per message would have made #16 drop the second check run as a repeated hook. So `ToolCall.id` is now unique within its session, and the adapter builds it from the message id and the call id (#9). A call nested inside a Code Mode script gets an id the host mints (`call_26db09cc5002…`).

**`messageID` also says which calls run side by side** (#85, measured on 2.6.1). The host starts the calls of one message together, so `sleep 0.5; git commit` and a second call beside it overlapped. It starts the next step once each has ended or moved to the background. The port names it `ToolCall.step`, and the host check proves both.

## 3. Pipes

The shell is the user's login shell (`/bin/zsh` on this machine), with `pipefail` off:

| Command                                         | Reported exit code   |
| ----------------------------------------------- | -------------------- |
| `sh -c 'echo failing; exit 3' 2>&1 \| tail -40` | 0                    |
| `false \| true; echo "status=$?"`               | 0, prints `status=0` |
| `set -o pipefail; sh -c 'exit 3' \| tail -1`    | 3                    |

The payload has no field for a pipe or for `pipefail`. Only the command text says so, and what a pipeline reports depends on the shell and its options. So a piped run counts as a receipt only when OMH turned `pipefail` on for it: #16 added `ToolChange.pipefail`, which the adapter applies by putting `set -o pipefail; ` before the command under bash, zsh or ksh, and `ToolResult.pipefail`, which says it did. The host runs the user's `SHELL`, except fish and nu, which it replaces with its own default (`/bin/zsh` on macOS), so under those the adapter leaves the command alone. `bun run host-check` confirms the two agree. Which forms count is in `gate/check-line.ts` (#16, #69).

**Measured later, on 2.5.1 to 2.6.6 (2026-12-21): how the shell tool builds a command's environment** (#108). "Login shell" above means the user's `SHELL`: the host runs it with `-c` (zsh with `+o nomatch -c`), not as a login shell, so it reads no profile but zsh's `.zshenv`. The environment comes in three steps:

1. **The session's own environment, or else the server's.** The TUI on a local server, and `opencode run` against the shared one, replace a session's environment with their own process's (`PUT /api/session/:id/environment`, "Replace the process environment used by local shell commands for this session"). So the Conductor's commands run in the terminal the user started the TUI in, which need not be the one that started the server. A session no client set, such as a Scout's, gets the server's.
2. **What the host's shell sets on every command, by release.** Up to 2.6.3, `TERM=xterm-256color` and `OPENCODE_TERMINAL=1`. From 2.6.4 (anomalyco/opencode#72433), `OPENCODE_TERMINAL=1`, `TERM=dumb`, `NO_COLOR=1`, `COLORTERM=""`, `PAGER`, `GIT_PAGER` and `GH_PAGER` set to `cat`, `GIT_EDITOR` and `GIT_SEQUENCE_EDITOR` set to `false`, `GIT_TERMINAL_PROMPT=0`, `DEBIAN_FRONTEND=noninteractive`, `CARGO_TERM_PROGRESS_WHEN=never`, `PIP_NO_INPUT=1` and `PIP_PROGRESS_BAR=off`.
3. **The shell tool's own, after the plugin hook `shell` `create.before`.** `AGENT=1`, `OPENCODE=1`, `AI_AGENT=opencode` unless one is set, the session's `OPENCODE_SESSION_ID`, and ripgrep's folder at the end of `PATH`.

The hook's input, `{ command, cwd, timeout, shell, env }`, holds the first two steps but no session id. The adapter matches it to the session by the line `execute.before` let through, and OMH's own run of the check gets that environment with step 3 added, but not the session's id or ripgrep's folder (`shell-env.ts`). Before a session's first shell call it falls back to the server's environment with steps 2 and 3. Two host checks compare `env` in both runs, one with a session environment set as the TUI sets it.

## 4. A throw in `execute.before`

The probe threw `Error("PROBE REFUSAL: a push needs a receipt for this tree")` on the first call of a two-call script. The model's next request carried this as that call's result:

```json
{
  "role": "tool",
  "tool_call_id": "stubcall_12",
  "content": "{\"error\":{\"type\":\"unknown\",\"message\":\"PROBE REFUSAL: a push needs a receipt for this tree\"},\"content\":[]}"
}
```

The command did not run, and the second call ran normally. The run ended with `outcome: "succeeded"`. The host records the failure as type `unknown`, not `Tool.Error`, but the message reaches the model verbatim, which is what `ToolRefusal` needs. **A refused call gets no `execute.after`**, and the port now says so: any state that `onToolBefore` starts for a call must not wait for `onToolAfter` to clear it.

**Neither does a call whose permission the user rejects** (#85, measured on 2.6.1): the run ends there, and the calls beside it get none either. A call that a rule denies does get one, with `status: "error"`.

## 5. Awaiting in `execute.before`

The host awaits the hook's promise before the tool runs:

- **A sleep**: the hook slept 1.5 s. Relative to `execute.before`, it resolved at +1,502 ms, the command ran at +1,576 ms, and `execute.after` fired at +1,579 ms.
- **A question to the user**: the hook created a form with `ctx.session.form.create` and polled it. The driver answered over the server's API about 1.2 s later, as a user would. On "yes", the command ran 140 ms after the answer. On "no", the hook threw and the call was refused as in section 4.

So the ship guard can ask the user before it decides (#19), and it never needs the refuse-instead fallback.

**One limit:** the hook gets only the payload, with no abort signal. Interrupting the session while the hook waited for its form did this:

- the host dropped the call (`error.type: "aborted"`, "Tool execution interrupted")
- the run ended with `outcome: "interrupted"`
- the form stayed `pending`, still listed for the session

An orphaned question would keep `hasOpenQuestion` true, which holds `build` at every stop (#6). So `onToolBefore` now gives its handler a `signal`, aborted if the host drops the call. The adapter can abort it on the session's `session.execution.interrupted` event, whose `reason` is `user`, `shutdown`, `superseded` or `inactivity`. An `ask` given that signal then cancels its form and resolves `dismissed`.

A reload would orphan the form the same way, since nothing else cancels it. So the host a module receives (`ScopedHost`) also aborts that signal when the plugin stops, and no handler has to merge it with `ctx.signal` itself.

## 6. Tool names, arguments and the working directory

These are the tools a stub model's request offered, read from the request itself:

| Tool    | Arguments                                      | `ToolCall.kind` | Where `command` or `paths` comes from                                                                         |
| ------- | ---------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------- |
| `shell` | `command`, `workdir`, `timeout`, `background`  | `shell`         | `command`. `cwd` is `workdir` resolved against the session's directory, or that directory when there is none. |
| `edit`  | `path`, `oldString`, `newString`, `replaceAll` | `edit`          | `path`, relative or absolute.                                                                                 |
| `write` | `path`, `content`                              | `edit`          | `path`, relative or absolute.                                                                                 |
| `patch` | `patchText`                                    | `edit`          | Each `*** Add File:`, `*** Update File:`, `*** Delete File:` and `*** Move to:` header in `patchText`.        |

Every other tool on offer maps to `other`: `read`, `glob`, `grep`, `question`, `skill`, `subagent`, `webfetch`, `websearch`, and `execute`, the Code Mode script tool.

- **The offer depends on the model.** A model the host reads as GPT-family (the stub served one as `gpt-5.5`) gets `patch` instead of `edit` and `write`. A call to a tool not on offer fails with "No tool named … is currently available", after `execute.before` and with no `execute.after`.
- **The hook sees the host's name.** A model calling `bash` is repaired to `shell` before the hook runs: the hook reads `tool: "shell"`, and the model is told to call `shell` next time. So the adapter's map lists only the names above.
- **No working directory carries over.** `cd /tmp && pwd` printed `/tmp`, and the next call's `pwd` printed the session's directory again. Each call is a new process.
- **`workdir` arrives raw.** The hook received `workdir: "sub"`, and the command ran in `<session directory>/sub`. The session's directory can change during a session (the Code Mode tool `opencode.session.move`), so the adapter resolves against the session's directory at the time of the call, not the plugin's location at setup.

**An automation runs a shell command outside the hooks.** A Code Mode script cannot call `shell`, `edit` or `write`: `tools.shell(…)` fails with "Unknown tool 'shell'". But the script called `tools.automation.create` with `{ trigger: { type: "at", at: "in 3 seconds" }, action: { type: "shell", command: "pwd > automation-ran.txt; exit 9" } }`. Three seconds later the file appeared in the project, and no `execute.before` for a shell call ever fired. The only trace is the nested call `automation_create`, with `codemode: true` and the command in `input.action.command`. A `git push` scheduled this way would pass the ship guard. Invariant 2 says the Conductor's limits are the host's permissions, so the fix is to deny the Conductor the automation tools (#23).

**Since 2.6.0 a script can call `shell`, `edit` and `write`.** Each such call reaches both hooks under its own name, with an id of its own, so the receipts and the ship guard read it like any other. A script can call `subagent` too, which asks the same permission as the model's own call, so the Conductor still can't start `general` from one. The host check proves both.

## 7. Tree hash

The issue's command, from a copy of the index, was timed against the same command from an empty index, 20 runs each after one warm-up:

```sh
# copied index
cp "$(git rev-parse --path-format=absolute --git-path index)" "$TMP" \
  && GIT_INDEX_FILE="$TMP" git add -A && GIT_INDEX_FILE="$TMP" git write-tree
# empty index
rm -f "$TMP" && GIT_INDEX_FILE="$TMP" git add -A && GIT_INDEX_FILE="$TMP" git write-tree
# an index OMH keeps: seeded once from a copy, then reused
GIT_INDEX_FILE="$OWN" git add -A && GIT_INDEX_FILE="$OWN" git write-tree
```

Each repo was dirtied the same way: 60 files modified, 25 untracked files added, 5 files deleted and an ignored `node_modules/`. Then `git status` ran once, as an editor or the agent would.

| Repo                                               | Stat cache                                                | Index     | p50      | p95      |
| -------------------------------------------------- | --------------------------------------------------------- | --------- | -------- | -------- |
| generated: 12,001 files of 1–16 KB                 | fresh                                                     | copied    | 100 ms   | 101 ms   |
|                                                    | fresh                                                     | empty     | 702 ms   | 708 ms   |
| shallow clone of `golang/go`: 16,795 files, 241 MB | fresh                                                     | copied    | 149 ms   | 152 ms   |
|                                                    | fresh                                                     | empty     | 1,102 ms | 1,113 ms |
|                                                    | fresh                                                     | OMH's own | 106 ms   | 107 ms   |
|                                                    | stale: every file touched, the user's index not refreshed | copied    | 1,176 ms | 1,217 ms |
|                                                    | stale                                                     | OMH's own | 105 ms   | 108 ms   |

On the stale clone, OMH's own index paid one full hash of 1,179 ms on its first run. An earlier series on the generated repo gave 101 ms (copied) and 707 ms (empty) at p50. Every series returned one stable tree, and the real index file kept the same checksum.

- **The copy meets the target**, at a third to a half of the 300 ms budget at p50 on these repos. CI runners are slower than this machine, so the margin matters.
- **An empty index is wrong as well as slow.** On a clean checkout of the clone, the copied index gave exactly `HEAD^{tree}` (`ff6925c6…`). The empty index gave `f029e51a…`, because 10 tracked files match `.gitignore` (such as `src/cmd/objdump/testdata/go116.o`), and `git add -A` never adds an ignored file. Its hash could never match the commit tree the ship guard checks. Starting empty is right only when no index exists, as in a fresh `git init`, which is how #11 already treats it.
- **A copy cannot keep what it refreshes.** When the user's index holds stale stat data, every copy hashes every file again, about 1.2 s per stop here. Stale stat data follows from a formatter that rewrites files unchanged, a build that touches sources, or a checkout made by another tool. This lasts until something refreshes the real index, and OMH must never write that index itself. A plain `git status` does refresh it: on a repo with every file touched, it rewrote the index, while `git --no-optional-locks status` left it as it was. So the stale case lasts until the agent, the user or a tool next runs an ordinary git command in that worktree. An index that OMH keeps under `<git-common-dir>/omh/`, one per worktree, refreshes itself and pays the full hash once. Two changes keep it safe:
  - Reseed it from a copy of the real index whenever the real one changes, so a file the user stops tracking is not kept.
  - Have each hash work on a temp copy and rename it back, so two concurrent hashes never contend for its lock.

## 8. Linked worktrees

From a subdirectory of a linked worktree:

```text
git rev-parse --path-format=absolute --git-common-dir  → <root>/main/.git
git rev-parse --path-format=absolute --git-dir         → <root>/main/.git/worktrees/linked
git rev-parse --path-format=absolute --git-path index  → <root>/main/.git/worktrees/linked/index
.git in the linked worktree is a file: "gitdir: <root>/main/.git/worktrees/linked"
```

The common dir is the shared one, and the main checkout resolves it the same way. `<common dir>/omh/runs/` was created, a file was written there and renamed into place, and neither worktree's `git status --ignored` showed anything. `--git-path index` resolves to each worktree's own index, so a tree hash copies the right one. Without `--path-format=absolute` the main checkout prints `.git` relative to the current directory. So OMH always passes it, which needs git 2.31 or later.

## 9. Packaging

- **The config key is `plugins`.** In `opencode.json` it lists entries, each a spec string or `{ "package": spec, "options": {…} }`. The plugin reads its options as `ctx.options`. A string that starts with `-` removes a plugin that a broader config added.
- **The specs measured:**

  | Spec                                 | Result                                                                                              |
  | ------------------------------------ | --------------------------------------------------------------------------------------------------- |
  | `./rel`, relative to the config file | loaded from `rel/index.ts`                                                                          |
  | `/abs/exports`, a directory          | loaded through its `package.json` `exports`, with no index file                                     |
  | `file:///abs/both`                   | `server.ts` won over `index.ts`                                                                     |
  | `git+file:///abs/gitpkg`             | installed as a package pinned to the commit (`"version": "cf2c2ec…"`), then loaded                  |
  | `/abs/file/index.ts`, a file         | dropped. The only trace is a `WARN` "configured plugin path must be a directory" in the server log. |

  A directory resolves `server`, then `index`, unless its `package.json` has both `name` and `exports`, in which case the host resolves through `exports`. 4.13 recorded on 2.5.0 that a directory never resolved through its `package.json`, so #32 tests the published layout on the pinned host rather than relying on either reading.
- **An npm name** installs through the host's own package manager into its cache home, where the git spec above landed too, and the plugin is listed with `source.type: "package"`. `opencode plugin add <spec>` writes the global config, and `opencode plugin check` reports updates. This was read from the 2.5.1 bundle, not run, because nothing is published yet (#32).
- **The SDK is `@opencode/plugin`**, latest 2.5.1. `@opencode-ai/plugin` (1.19.6) belongs to OpenCode 1. A plugin is a default export `{ id, setup(ctx) }`. `ctx.tool.hook("execute.before" | "execute.after", callback)` resolves to `{ dispose }`. `ctx.location.directory` is the location the plugin serves.
- **The CLI on npm is `@opencode/cli`**, whose 2.5.1 release ships both an `opencode` and an `opencode2` binary.

## Changes to `HostPort`

Applied in `packages/core/src/host/` with this note:

| Change                                                                        | Why                                                                                                                                           |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `onToolBefore`'s handler takes a `signal`, aborted if the host drops the call | An interrupt leaves a pending question open, and the hook is never told (section 5). The fake's `emitToolBefore` takes the signal.            |
| `ScopedHost` also aborts that signal when the plugin stops                    | A reload would orphan the question too (section 5). One place merges the two signals, instead of every handler.                               |
| `onToolBefore`'s handler may return `{ timeoutMs }` for a shell call          | A check past 2 minutes moves to the background and reports no exit code, so OMH would run it again (section 1). The fake returns the longest. |
| `ToolResult.ms`: the run time the host reports, or `null` if none             | The host times the run, while the time between the hooks overstates it (section 1). #16 then needs no clock and no map from before to after.  |
| `ToolCall.id` is unique within its session                                    | The host's id is the provider's, which can repeat (section 2).                                                                                |
| `onToolAfter` never sees a refused call                                       | Measured in section 4.                                                                                                                        |

## Notes for later issues

- **#9, the adapter:**
  - Build `ToolCall.id`, and a tool entry's `callId`, from the message id and the host's call id.
  - Map the names in section 6, and parse `patch` headers for paths.
  - Resolve `workdir` and relative paths against the session's directory at the time of the call.
  - Abort the `onToolBefore` signals of a session when it is interrupted, and cancel the form when an aborted `ask` is dismissed.
  - Convert `wallTimeSeconds` to whole `ms`, and turn `status: "error"` into `exitCode: null` and `ms: null`, with the error message as `output`.
  - When handlers return `timeoutMs` for a shell call that does not run in the background, set `input.timeout` to the longest one, unless the call's own timeout, or the default 120,000 ms, is longer.
  - Pin `@opencode/plugin` 2.5.1.
- **#11, the tree hash:** keep the copied index, never an empty one where an index exists. Weigh an index OMH keeps per worktree (section 7) against a full hash per stop whenever the user's stat cache is stale. Since a plain `git status` ends the stale case, the copy alone is the simpler start: record each hash's time in the trace, and add OMH's own index if the field trial (#33) shows a p95 over the target.
- **#15, the runner:** a failed edit still fires `onToolAfter`, with `status: "error"` on the host's side, and a refused one fires nothing. So raise `edited` from the tree, not from the call.
- **#16, receipts:** take `ms` from `ToolResult`. `output` keeps its last 1,000 lines, which covers the 4 KB tail.
  - From `onToolBefore`, return `{ timeoutMs: checkTimeoutMs }` for a call that runs the check in the repo root, so a long check stays in the foreground and gives a receipt. Only a check past that limit, or one sent to the background, gives none, and OMH then runs it once, at the stop after it ends (#164).
  - Record a receipt only from the quest's own session, never a helper's. Scouts run while the Conductor edits, so the tree hashed after a helper's run may not be the tree it tested.
- **#19, the ship guard:** `ask` works inside `onToolBefore`. Pass the handler's `signal` to it, and refuse when the answer is `dismissed`. The signal also aborts when the plugin stops, so the guard needs no `ctx.signal` of its own.
- **#23, the Conductor:** deny it the automation tools through its permissions. That closes the shell path that bypasses the hooks (section 6). Confirm which permission key covers `automation_create`. If none does, the nested `automation_create` call still reaches `execute.before` with its command in `input.action.command`, so a hook can refuse it.
- **#32, packaging:** a directory spec resolves through `package.json` `exports` when the manifest has `name`. A path to a file is dropped with a log line only.
