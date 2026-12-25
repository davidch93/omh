# packages/opencode2

Adds to the root `AGENTS.md`. This is the only package that imports an OpenCode package.

## Map

Under `src/`:

- `index.ts`: the plugin entry, a default `{ id, setup }`. It refuses an unsupported release, reads `OMH_DEBUG`, `SHELL` and `AI_AGENT`, creates the host and calls core's `start()`.
- `tui.ts`: the part OpenCode's terminal UI loads, the package's `./tui`. It shows OMH's question, which the TUI drops on its own (anomalyco/opencode#68534).
- `host.ts`: wires `HostPort` from the modules below, and nothing else.
- `hooks/`: the `on*` hooks, one file per host hook family (`prompt`, `tools`, `idle`, `run-end`, `usage`), each built on `handlers.ts`. `context.ts` serves no port method: the host's `context` hook, held while a helper lives, offers that helper's session its `submit` tool. `inflight.ts` aborts a running hook's signal when the user interrupts.
- `permissions/`: what an agent may do, and what the host is asked.
  - `rules.ts`: OMH's permissions as host rules.
  - `unseen.ts`: refuses, in the tool hook, what the rules on an agent deny and no permission check sees.
  - `shell-line.ts`: reads a shell line as plain commands, or refuses to: an allowlisted agent's, since the host's check passes over the rest of a line, and OMH's own run's, for its permission.
  - `outside.ts`: where an allowlisted agent's shell line leaves the project, and the `external_directory` permission it asks for that.
  - `request.ts`: asks the host's permission for what the host doesn't ask by itself, and closes the request when the run is interrupted.
- `sessions/`: what OMH reads of a session and does in one.
  - `sessions.ts`, `events.ts`: session reads, a subagent's chain of parents included, and the host's event stream.
  - `ask.ts`, `queries.ts`: forms, and what OMH asks of a session.
  - `notices.ts`: posts a notice, a quiet one a second after the session's run has ended.
  - `helpers.ts`: read-only helper sessions that answer through one `submit` tool.
- `agents.ts`: the agents OMH registers or transforms, their rules kept over the project's and the session's. For a helper it also keeps the user's denies, which its session's rules would lift.
- `slash-commands.ts`: the slash commands OMH registers. One switches the session to its agent and prompts it, and its error goes on to the host.
- `exec.ts`: OMH's own run of the check, once the host's `shell` permission lets the Conductor run that line.
- `shell-env.ts`: the environment the host's shell tool gives a session's commands, which OMH's own run of the check gets too: read at `shell` `create.before`, or the release's variables before the session's first shell call.
- `vocabulary.ts`: the one map from OpenCode's tool names, argument keys and token counts to OMH's words.
- `experimental.ts`: every experimental OpenCode call, each behind one function.
- `metadata.ts`: the mark on OMH's notices, questions and permission requests, by which `tui.ts` and `permissions/request.ts` know their own, and the one on a check that must open no request.
- `safety.ts`: `withHostSafety`, `withRefusals` and the payload validator.
- `registrations.ts`: `once`, `released`, `shared`, `fanOut` and `both`, by which a host registration is held while something needs it and released once.
- `remember.ts`: a map that keeps its newest entries.
- `debug.ts`: the debug log, written only when `OMH_DEBUG=1`.
- `version.ts`: the OpenCode releases the adapter loads on.
- `testing.ts`: for tests, `createStub()`, a stub of the plugin context, and `stubHost()`, the adapter's `HostPort` over it, with payload builders.

`host-check/` boots a private OpenCode on a stub model (`model.ts`) and loads `plugin/` instead of the plugin entry: the adapter's real host, started by core's `start()` with a probe module in place of OMH's features. A project made with `features` runs OMH's own instead, for a check of what a user gets. The TUI loads `tui.ts` as it is.

There is one check per host behaviour, in `checks/` by what it is about, and `checks.ts` lists them in the order they run. They share `check.ts` (what a check is), `projects.ts` (what they run in), `replies.ts` (what the model says), `drive.ts` (runs a session and waits) and `seen.ts` (reads what came of it).

`scripts/pack.ts` builds the package users install, `opencode-omh`: one bundle with core and assets inside, and a small one for the TUI. Its manifest has no `workspaces`, `scripts` or dependencies: OpenCode can't install a git package that has workspaces, or a script to build or install it.

## Rules

- Import `@opencode/plugin` for types only. The host provides it, and refuses a plugin-local copy.
- Run every hook body inside `withHostSafety`, or `withRefusals` where a `ToolRefusal` must pass (rule 7). A command's `execute` is no hook: it logs its error and throws it again. Parse each payload with core's schemas through the validator, which logs and drops one that fails.
- An OpenCode tool name or argument key goes in `vocabulary.ts`, and an experimental call in `experimental.ts`. A new host hook family is a new file in `hooks/` on `createHandlers`, wired in `host.ts`.
- A registration holds its host hook only while something needs it, so the plugin's stop leaves nothing behind and a reload starts with one of each.
- Trust a measurement over OpenCode's docs. [Host facts](../../docs/reference/host-facts.md) has what was measured, and each section there names the host checks that cover it. Add a fact and its check when you rely on a new behaviour.
- Tests drive the adapter through `stubHost()` and the stub's hooks and events, never a running OpenCode.

## Host check

`bun run check` proves the adapter against the stub only. After a change here also run the host check, which CI repeats on such a PR and every day, on the oldest release supported and on npm's `latest`:

```sh
bun run host-check [path/to/opencode]
```

A host behaviour that OMH starts to rely on, and no check covers, gets one in the file for it under `host-check/checks/`, named for the port methods it proves. [check-an-opencode-release.md](../../docs/how-to/check-an-opencode-release.md) explains how to read a failure and widen the supported range. [smoke-test.md](../../docs/how-to/smoke-test.md) covers what only a person can see in the TUI.
