# Smoke-test OMH in OpenCode

This guide checks that OpenCode 2.5.1 loads OMH from a local checkout and that the adapter sees a session's hooks. Run it after a change to `packages/opencode2`, and before a release. [The host check](check-an-opencode-release.md) checks each host behaviour OMH relies on, in one command; this guide covers what only a person can see: the real entry in the TUI.

You need OpenCode 2.5.1 or a later 2.5 release (`opencode --version` prints `opencode v2.5.1`), Bun, and this repo with `bun install` run. Try it in a throwaway git repo, not in a project you care about, since the model edits files there.

## 1. Point OpenCode at the checkout

In the throwaway repo's `opencode.json`, add the plugin by its directory:

```jsonc
{
  "plugins": [{ "package": "file:///absolute/path/to/omh/packages/opencode2" }]
}
```

Name the directory, not `src/index.ts`: OpenCode drops a path to a file with only a warning in its log. Leave `options` out for the defaults.

## 2. Start OpenCode with debug logging

```sh
OMH_DEBUG=1 opencode --standalone
```

`--standalone` starts a private server that inherits `OMH_DEBUG`. Without it, the TUI connects to OpenCode's background service, which never sees the variable.

`opencode plugin list` in the repo lists `omh`. OpenCode lists a plugin whose setup failed as failed, with its message: for invalid options, one line that names each wrong key. On a release outside `engines.opencode` in `packages/opencode2/package.json`, the message names the supported range and the release it found, and sessions run without OMH.

## 3. Run one short session

Send one prompt that makes the agent edit a file and run a shell command that fails, for example:

> Write `hello.txt` with the text `hi`, then run `cat hello.txt; exit 3`.

Wait for the agent to stop.

## 4. Read the debug log

```sh
cat "$(git rev-parse --git-common-dir)/omh/debug.log"
```

Each line is `<ISO time> <hook> <JSON fields>`. The session above logs, in order:

| Line          | Shows                                                                     |
| ------------- | ------------------------------------------------------------------------- |
| `prompt`      | the session and the message id                                            |
| `context`     | one per model request, with the number of messages sent                   |
| `tool.before` | the tool and the call id, `<message id>/<call id>`                        |
| `tool.after`  | the same call id, and `"exitCode":3` for the shell run (`null` otherwise) |
| `usage`       | the session's running token totals after each request                     |
| `idle`        | the stop, with the number of jobs still running                           |

A line `error` names the hook whose handler threw: OMH caught it, and the session carried on. A line `invalid` names a host payload that failed its schema, once per kind.

## 5. Check a folder outside git

Open OpenCode, with the same plugin entry, in a folder that is not inside a git repo. OpenCode loads OMH without an error, and OMH registers nothing there, so no debug log is written.

## What a command's reply costs

OpenCode 2.5.1 gives a plugin command no way to show text without starting a turn. The host's own `/goal` shows its status by failing, and OMH's commands, such as `/map`, do the same: the reply arrives as the command's error. So `/map` costs no turn, no tokens and nothing in the agent's context, but the TUI shows its reply as an error toast titled "Failed to run command", as plain text rather than a rendered diagram.
